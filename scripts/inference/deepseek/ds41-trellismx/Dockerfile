# syntax=docker/dockerfile:1
# The DeepSeek-V4.1-Flash TrellisMX package's own prebuilt Flare runner, packaged the
# way its runner/Dockerfile does (nothing is compiled) with two local differences:
#
#   - The base is pinned by digest and the runner by sha256 (pins.sh); the build
#     refuses a runner with any other hash, and both are labels the run script checks.
#   - The runtime user is uid 1000 with home /flare-home, not the upstream uid 10001
#     with /home/flare. The run script runs flare as desktop's operator (uid 1000) so
#     the state root mounted at /flare-home stays theirs, as for the GLM v16/v17
#     images. Flare finds its state through getpwuid, not $HOME: a uid with no passwd
#     entry stops with "cannot resolve home directory" (seen with this runner on a
#     bare trixie image, 2026-12-04), so uid 1000 needs the entry made here.
#
# Built by build-ds41-trellismx-image.sh with the downloaded package's runner/ folder
# as the context; that folder is covered by package.manifest.
ARG BASE_IMAGE=debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
FROM ${BASE_IMAGE}
ARG BASE_IMAGE
ARG RUNNER_SHA256

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates libgcc-s1 libstdc++6 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 1000 flare \
    && useradd --uid 1000 --gid 1000 --home-dir /flare-home --no-create-home --no-log-init \
        --shell /usr/sbin/nologin flare \
    && install -d -o 1000 -g 1000 -m 700 /flare-home \
    && test "$(getent passwd 1000 | cut -d: -f6)" = /flare-home

COPY --chmod=755 flare-linux-x86_64 /usr/local/bin/flare
RUN test -n "$RUNNER_SHA256" \
    && echo "$RUNNER_SHA256  /usr/local/bin/flare" | sha256sum -c - \
    && /usr/local/bin/flare --version
COPY LICENSE NOTICE THIRD_PARTY_NOTICES.md /usr/share/doc/flare/
COPY licenses/PyTorch.txt /usr/share/doc/flare/licenses/PyTorch.txt

LABEL ai.peterstorm.inference.flare-runner-sha256="${RUNNER_SHA256}" \
      ai.peterstorm.inference.base-image="${BASE_IMAGE}"
ENV NVIDIA_DRIVER_CAPABILITIES=compute,utility HOME=/flare-home
USER 1000:1000
WORKDIR /flare-home
EXPOSE 8000
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/local/bin/flare"]
CMD ["--help"]
