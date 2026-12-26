# .#scaleway as a local VM, for ./run.sh. The node's own system is changed only where the trial needs it: root may
# log in over ssh, the age key is the trial's, Argo CD reads the trial's repository, and the cluster's DNS knows the
# site's name. Added are the stand-ins for what the node finds around it. They run in a network namespace with a network card of its own on the private
# network, so that the node and its pods meet them the way they meet another machine:
#   172.16.32.7      the managed PostgreSQL (its own CA, verify-full), a git server, Let's Encrypt (pebble)
#   169.254.42.42    the cloud's metadata service
#   10.9.9.9, 192.168.77.7    somebody's internal network
#   198.51.99.9      a public address
# The last four and .7 answer on HTTP; which of them the chatbot may reach is for run.sh to ask.
# Build: nix build --impure --expr 'import ./tests/scaleway-trial/vm.nix (builtins.getFlake (toString ./.)).nixosConfigurations.scaleway'
scaleway:
(scaleway.extendModules {
  modules = [
    ({ lib, pkgs, modulesPath, ... }:
      let
        database = "172.16.32.7";
        others = [ "169.254.42.42" "10.9.9.9" "192.168.77.7" "198.51.99.9" ];
        host = "chat.dotslash.dev";
        node = scaleway.config.dotfiles.k3s.nodeAddress;
        repoURL = "http://${database}:8080/repo.git";
        appset = scaleway.config.services.k3s.manifests.argocd-root-appset.content;
        outside = {
          after = [ "trial-network.service" ];
          requires = [ "trial-network.service" ];
          serviceConfig.NetworkNamespacePath = "/run/netns/outside";
        };
        service = command: outside // {
          wantedBy = [ "multi-user.target" ];
          serviceConfig = outside.serviceConfig // { ExecStart = command; Restart = "on-failure"; };
        };
        web = pkgs.writeText "lighttpd.conf" ''
          server.document-root = "${pkgs.writeTextDir "index.html" "reached\n"}"
          server.modules = ("mod_alias", "mod_cgi", "mod_setenv")
          index-file.names = ("index.html")
          server.port = 80
          $SERVER["socket"] == ":443" { }
          $SERVER["socket"] == ":8080" { }
          alias.url = ("/repo.git" => "${pkgs.git}/libexec/git-core/git-http-backend")
          $HTTP["url"] =~ "^/repo.git" {
            cgi.assign = ("" => "")
            setenv.add-environment = ("GIT_PROJECT_ROOT" => "/trial/repo.git", "GIT_HTTP_EXPORT_ALL" => "1",
              "GIT_CONFIG_COUNT" => "1", "GIT_CONFIG_KEY_0" => "safe.directory", "GIT_CONFIG_VALUE_0" => "*")
          }
        '';
        pebble = pkgs.writeText "pebble.json" (builtins.toJSON {
          pebble = {
            listenAddress = "0.0.0.0:14000";
            managementListenAddress = "0.0.0.0:15000";
            certificate = "/trial/tls/server.crt";
            privateKey = "/trial/tls/server.key";
            httpPort = 80;
            tlsPort = 443;
            ocspResponderURL = "";
            externalAccountBindingRequired = false;
          };
        });
      in
      {
        imports = [ (modulesPath + "/virtualisation/qemu-vm.nix") ];

        virtualisation = {
          cores = 4;
          memorySize = 6144;
          diskSize = 20480;
          graphics = false;
          # What run.sh prepared: keys, the repository, the image.
          sharedDirectories.trial = { source = "$TRIAL"; target = "/trial"; };
          forwardPorts = [{ from = "host"; host.address = "127.0.0.1"; host.port = 2222; guest.port = 22; }];
          # Two more cards on one hub: the node's on the private network, and the other machine's.
          qemu.options = lib.concatLists (lib.imap1 (i: _: [
            "-netdev hubport,id=private${toString i},hubid=1"
            "-device virtio-net-pci,netdev=private${toString i},mac=52:54:00:20:00:0${toString i}"
          ]) [ "node" "outside" ]);
        };
        systemd.network.links = {
          "10-private" = { matchConfig.MACAddress = "52:54:00:20:00:01"; linkConfig.Name = "private"; };
          "10-outside" = { matchConfig.MACAddress = "52:54:00:20:00:02"; linkConfig.Name = "outside"; };
        };
        networking.networkmanager.unmanaged = [ "private" "outside" ];
        networking.dhcpcd.denyInterfaces = [ "private" "outside" ];

        systemd.services = {
          trial-network = {
            wantedBy = [ "multi-user.target" ];
            before = [ "k3s.service" "sshd.service" ];
            path = [ pkgs.iproute2 ];
            serviceConfig = { Type = "oneshot"; RemainAfterExit = true; };
            unitConfig.RequiresMountsFor = "/trial";
            script = ''
              install -D -m 600 /trial/age.txt /var/lib/sops-nix/keys.txt
              install -D -m 644 /trial/ssh.pub /etc/ssh/authorized_keys.d/root
              mkdir -p /var/lib/rancher/k3s/agent/images
              ln -sfn /trial/image.tar /var/lib/rancher/k3s/agent/images/chatbot.tar
              ip address add ${node}/24 dev private
              ip link set private up
              ip netns add outside
              ip link set outside netns outside
              ip -n outside link set lo up
              ip -n outside address add ${database}/24 dev outside
              ip -n outside link set outside up
              ${lib.concatMapStrings (a: ''
                ip -n outside address add ${a}/32 dev outside
                ip route add ${a} via ${database} dev private
              '') others}
            '';
          };
          k3s = { after = [ "trial-network.service" ]; requires = [ "trial-network.service" ]; };
          postgresql = outside;
          postgresql-setup = outside;
          trial-web = service "${pkgs.lighttpd}/bin/lighttpd -D -f ${web}";
          trial-dns = service "${pkgs.dnsmasq}/bin/dnsmasq -k -p 53 --no-resolv --no-hosts --address=/${host}/${node} --user=root";
          trial-acme = service "${pkgs.pebble}/bin/pebble -config ${pebble} -dnsserver ${database}:53" // {
            environment.PEBBLE_VA_NOSLEEP = "1";
          };
        };

        services.postgresql = {
          enable = true;
          package = pkgs.postgresql_16;
          enableTCPIP = true;
          settings = { ssl = true; ssl_cert_file = "/var/lib/trial-tls/server.crt"; ssl_key_file = "/var/lib/trial-tls/server.key"; };
          # As Terraform leaves it: a database made by the admin, a user with ALL on it, and the README's grant.
          initialScript = pkgs.writeText "init.sql" ''
            CREATE ROLE chatbot LOGIN PASSWORD 'p@ss/w:rd#1';
            CREATE DATABASE chatbot;
            GRANT ALL ON DATABASE chatbot TO chatbot;
            \c chatbot
            GRANT USAGE, CREATE ON SCHEMA public TO chatbot;
          '';
          authentication = lib.mkForce ''
            local all all peer
            hostssl all all 0.0.0.0/0 scram-sha-256
          '';
        };
        systemd.tmpfiles.rules = [
          "C /var/lib/trial-tls/server.crt 0644 postgres postgres - /trial/tls/server.crt"
          "C /var/lib/trial-tls/server.key 0600 postgres postgres - /trial/tls/server.key"
        ];

        services.openssh.settings.PermitRootLogin = lib.mkForce "prohibit-password";

        # The same apps, from the repository that run.sh made.
        services.k3s.manifests.argocd-root-appset.content = lib.mkForce (
          let trial = builtins.replaceStrings [ "https://github.com/peterstorm/.dotfiles.git" ] [ repoURL ] (builtins.toJSON appset);
          in assert lib.assertMsg (lib.hasInfix repoURL trial && !lib.hasInfix "github.com" trial) "the apps would come from GitHub, not from this working tree";
          builtins.fromJSON trial);
        # In the cluster too, the public name must lead to the node: cert-manager asks for the page itself first.
        services.k3s.manifests.trial-dns.content = {
          apiVersion = "v1";
          kind = "ConfigMap";
          metadata = { name = "coredns-custom"; namespace = "kube-system"; };
          data."trial.server" = ''
            ${host}:53 {
              hosts {
                ${node} ${host}
              }
            }
          '';
        };
      })
  ];
}).config.system.build.vm
