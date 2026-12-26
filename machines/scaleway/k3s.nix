{ config, lib, ... }:
# The cluster's bootstrap, declared in the system instead of a Terraform stack: k3s's own Helm
# controller installs Cilium, cert-manager and Argo CD from charts nix fetched at build time (pinned by hash and
# served by the API server), and Argo CD's root ApplicationSet takes everything else from
# k8s/argocd-scaleway. A reinstall comes back with the same versions and no state to carry.
#
# Deviation from the homelab, which bootstraps the same pieces with Terraform
# (k8s/terraform-homelab/helm-cilium, argocd, applicationset) run on the node: here there is no
# Terraform state to keep, nothing needs the API server from outside (port 6443 stays closed), and
# a reinstall brings it all back. Versions and the ksops image match the homelab's
# (tests/scaleway-cluster-contract.sh, which also pins what the ingress depends on).
let
  nodeAddress = config.dotfiles.k3s.nodeAddress;
  # 80 and 443 are the ingress's (cilium below). The API server and Cilium must agree on the range.
  nodePorts = { from = 80; to = 32767; };
  repoURL = "https://github.com/peterstorm/.dotfiles.git";
in
{
  dotfiles.k3s.extraFlags = [ "--service-node-port-range=${toString nodePorts.from}-${toString nodePorts.to}" ];

  services.k3s.autoDeployCharts = {
    # Same chart as the homelab (k8s/terraform-homelab/helm-cilium: 1.19.8 is pinned there for the
    # CGroupSock feature-probe crash on 7.x kernels).
    cilium = {
      repo = "https://helm.cilium.io";
      name = "cilium";
      version = "1.19.8";
      hash = "sha256-aXTnTcwB6rOThbi4hA30g64xQGLGCp4bKQ30zTgoH+A=";
      targetNamespace = "kube-system";
      # There is no pod network until Cilium runs, so its install job has to use the host's.
      extraFieldDefinitions.spec.bootstrap = true;
      values = {
        kubeProxyReplacement = true;
        # The node address, not localhost: with kube-proxy replacement Cilium itself is how pods
        # reach the API server (the homelab's values carry the history: cilium/cilium#37537).
        k8sServiceHost = nodeAddress;
        k8sServicePort = "6443";
        bpf.masquerade = true;
        ipam.mode = "kubernetes";
        # Slim, for one node sharing 8 GB with Redis's 1 GB: no Hubble (flow observability is a
        # debugging tool; `cilium monitor` on the node covers that), one operator. Requests so the
        # scheduler accounts for them; no limit on the agent, whose OOM kill would take pod
        # networking down with it.
        hubble.enabled = false;
        resources.requests = { cpu = "100m"; memory = "160Mi"; };
        operator = {
          replicas = 1;
          resources = {
            requests = { cpu = "25m"; memory = "64Mi"; };
            limits.memory = "256Mi";
          };
        };
        # Kept as its own DaemonSet (Cilium's default and recommendation; the public ingress
        # runs on it) rather than embedded in the agent, which would save ~60 MB.
        envoy.resources = {
          requests = { cpu = "25m"; memory = "64Mi"; };
          limits.memory = "256Mi";
        };
        # Public traffic: Cilium answers node ports 80 and 443 on every address of the node, so it needs
        # neither a cloud load balancer nor the public address written down here. The host-network mode
        # would not do: it has one port for HTTP and HTTPS together.
        # envoy sets X-Forwarded-Proto and appends the visitor's address to X-Forwarded-For
        # (the chatbot's TRUSTED_PROXY_COUNT=1).
        ingressController = {
          enabled = true;
          loadbalancerMode = "shared";
          service = {
            type = "NodePort";
            insecureNodePort = 80;
            secureNodePort = 443;
          };
        };
        nodePort.range = "${toString nodePorts.from},${toString nodePorts.to}";
      };
    };

    # Certificates for the ingresses. Same version as the homelab (k8s/terraform-homelab/helm-cert-manager).
    # The issuer is the app's own (k8s/argocd-scaleway/chatbot/issuer.yaml).
    cert-manager = {
      repo = "https://charts.jetstack.io";
      name = "cert-manager";
      version = "v1.21.2";
      hash = "sha256-c6VuFyjt1smfHzEIJhjDJZ0nmna369PUvcVHXCRC00o=";
      targetNamespace = "cert-manager";
      createNamespace = true;
      values = {
        crds.enabled = true;
        prometheus.enabled = false;
        startupapicheck.enabled = false;
        resources = {
          requests = { cpu = "10m"; memory = "48Mi"; };
          limits.memory = "192Mi";
        };
        webhook.resources = {
          requests = { cpu = "10m"; memory = "24Mi"; };
          limits.memory = "96Mi";
        };
        cainjector.resources = {
          requests = { cpu = "10m"; memory = "48Mi"; };
          limits.memory = "192Mi";
        };
      };
    };

    # Same chart as the homelab (k8s/terraform-homelab/argocd: 10.10.5 ships Argo CD v3.5.5, past
    # the 3.5.4 repo-server CVE fixes). The repoServer block is the homelab's ksops wiring
    # (k8s/terraform-homelab/argocd/values.yaml): keep the two in step.
    argo-cd = {
      repo = "https://argoproj.github.io/argo-helm";
      name = "argo-cd";
      version = "10.10.5";
      hash = "sha256-umRH7u1CvEHR8FJ3IQR7I2ME6XZpp7YobQK+ShZEuno=";
      targetNamespace = "argocd";
      createNamespace = true;
      values = {
        # No ingress: the UI is reached with `kubectl port-forward` over ssh
        # (k8s/terraform-scaleway/README.md). No SSO and no notifications on one operator's node.
        dex.enabled = false;
        notifications.enabled = false;

        # Slim: one replica each (the chart's default) and bounded memory, so a large sync cannot
        # crowd Redis. What remains is all needed: the application controller and repo server do
        # the syncing, the ApplicationSet controller runs the root appset, the server is the UI.
        controller.resources = {
          requests = { cpu = "100m"; memory = "256Mi"; };
          limits.memory = "768Mi";
        };
        server = {
          extraArgs = [ "--insecure" ];
          resources = {
            requests = { cpu = "25m"; memory = "64Mi"; };
            limits.memory = "256Mi";
          };
        };
        applicationSet.resources = {
          requests = { cpu = "10m"; memory = "32Mi"; };
          limits.memory = "128Mi";
        };
        redis.resources = {
          requests = { cpu = "10m"; memory = "32Mi"; };
          limits.memory = "128Mi";
        };

        configs.cm = {
          "kustomize.buildOptions" = "--enable-alpha-plugins --enable-exec";
          # Argo CD calls an Ingress healthy once a load balancer has given it an address. Here none ever
          # does (node ports), and the app would say Progressing for good. So Healthy says nothing about
          # whether an Ingress is served: ask /health and the certificate.
          "resource.customizations.health.networking.k8s.io_Ingress" = ''
            return { status = "Healthy", message = "served on the node's own ports" }
          '';
        };

        repoServer = {
          # kustomize + ksops run here per sync: the limit leaves room for that peak.
          resources = {
            requests = { cpu = "50m"; memory = "128Mi"; };
            limits.memory = "512Mi";
          };
          extraArgs = [ "--allow-oob-symlinks" ];
          volumes = [
            { name = "custom-tools"; emptyDir = { }; }
            { name = "sops-age-key"; secret.secretName = "sops-age-key"; }
          ];
          initContainers = [{
            name = "install-ksops";
            image = "viaductoss/ksops:v4.3.2";
            command = [ "/bin/sh" "-c" ];
            args = [ ''
              mv /usr/local/bin/ksops /custom-tools/ksops
              mv /usr/local/bin/kustomize /custom-tools/kustomize
            '' ];
            volumeMounts = [{ mountPath = "/custom-tools"; name = "custom-tools"; }];
          }];
          volumeMounts = [
            { mountPath = "/usr/local/bin/ksops"; name = "custom-tools"; subPath = "ksops"; }
            { mountPath = "/usr/local/bin/kustomize"; name = "custom-tools"; subPath = "kustomize"; }
            { mountPath = "/sops-age"; name = "sops-age-key"; }
          ];
          env = [
            { name = "XDG_CONFIG_HOME"; value = "/.config"; }
            { name = "SOPS_AGE_KEY_FILE"; value = "/sops-age/keys.txt"; }
          ];
        };
      };
    };
  };

  # The root ApplicationSet: one Argo CD app per directory of k8s/argocd-scaleway, deployed into
  # the namespace named after it (the homelab's appset, pointed at this node's directory). The
  # addon controller retries until the Argo CD chart has installed the ApplicationSet CRD.
  services.k3s.manifests.argocd-root-appset.content = {
    apiVersion = "argoproj.io/v1alpha1";
    kind = "ApplicationSet";
    metadata = {
      name = "root";
      namespace = "argocd";
    };
    spec = {
      goTemplate = true;
      goTemplateOptions = [ "missingkey=error" ];
      generators = [{
        git = {
          inherit repoURL;
          revision = "HEAD";
          directories = [{ path = "k8s/argocd-scaleway/*"; }];
        };
      }];
      template = {
        metadata.name = "{{.path.basename}}";
        spec = {
          project = "default";
          source = {
            inherit repoURL;
            targetRevision = "HEAD";
            path = "{{.path.path}}";
          };
          destination = {
            server = "https://kubernetes.default.svc";
            namespace = "{{.path.basename}}";
          };
          syncPolicy = {
            automated = {
              prune = true;
              selfHeal = true;
            };
            # A failed sync is retried, with the newest commit: without refresh the retries repeat the broken
            # one for minutes while the push that fixes it waits.
            retry = { limit = 5; refresh = true; };
            syncOptions = [ "CreateNamespace=true" "ServerSideApply=true" ];
          };
        };
      };
    };
  };
}
