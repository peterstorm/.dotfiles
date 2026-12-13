# syntax=docker/dockerfile:1
# Local Inference Lab's published Flare runtime (ghcr.io/local-inference-lab/flare,
# 0.7.4: NVIDIA/hyperflare-inference 1204b6d1, the runtime the TrellisMX 2.35 bpw card
# verifies on), pinned by digest, with one local difference:
#
#   - The runtime user is uid 1000 with home /flare-home, not the upstream uid 10001
#     (`flare`) with /home/flare. The run script runs flare as desktop's operator
#     (uid 1000) so the state root mounted at /flare-home stays theirs, as for the GLM
#     v16-v18 images. Flare finds its state through getpwuid, not $HOME: a uid with no
#     passwd entry stops with "cannot resolve home directory" (seen 2026-12-04), so
#     uid 1000 needs the entry made here.
#
# Nothing is compiled or downloaded: the build adds a passwd entry and a label. Built by
# build-ds41-trellismx-image.sh, which passes the pinned digest and checks the labels and
# `flare --version` of the result.
ARG FLARE_IMAGE=ghcr.io/local-inference-lab/flare@sha256:4a43375c7258f30a1c641ca9c19c5e15cc1811b78efdae05a0657ef5b4d7d3fe
FROM ${FLARE_IMAGE}
ARG FLARE_IMAGE

USER root
RUN groupadd --gid 1000 flareop \
    && useradd --uid 1000 --gid 1000 --home-dir /flare-home --no-create-home --no-log-init \
        --shell /usr/sbin/nologin flareop \
    && install -d -o 1000 -g 1000 -m 700 /flare-home \
    && test "$(getent passwd 1000 | cut -d: -f6)" = /flare-home

LABEL ai.peterstorm.inference.flare-image="${FLARE_IMAGE}"
ENV NVIDIA_DRIVER_CAPABILITIES=compute,utility HOME=/flare-home
USER 1000:1000
WORKDIR /flare-home
EXPOSE 8000
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/local/bin/flare"]
CMD ["--help"]
