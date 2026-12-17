# Cross-compile environment for the XR1710G (airoha/an7581, aarch64) mt76 module.
# Usage (from repo root):  firmware/scripts/build_in_docker.sh
FROM ubuntu:24.04

# APT mirror override (default: Tsinghua TUNA, much faster than archive.ubuntu.com
# on many networks). Pass --build-arg APT_MIRROR= to use the stock Ubuntu sources,
# or XRS_APT_MIRROR=<url> to build_in_docker.sh.
# Use http (not https): the base image has no ca-certificates before this layer.
ARG APT_MIRROR=http://mirrors.tuna.tsinghua.edu.cn/ubuntu
ENV DEBIAN_FRONTEND=noninteractive
RUN if [ -n "$APT_MIRROR" ] && [ -f /etc/apt/sources.list.d/ubuntu.sources ]; then \
      sed -i -E "s#https?://(archive|security)\.ubuntu\.com/ubuntu#${APT_MIRROR}#g" /etc/apt/sources.list.d/ubuntu.sources; \
      cat /etc/apt/sources.list.d/ubuntu.sources; \
    fi && \
    apt-get update && apt-get install -y --no-install-recommends \
      build-essential gcc g++ binutils patch bzip2 flex bison make unzip file \
      gawk gettext git libncurses-dev libz-dev libssl-dev libelf-dev \
      python3 python3-setuptools rsync subversion swig \
      time xsltproc zlib1g-dev curl wget ca-certificates ccache cpio \
      libsnmp-dev device-tree-compiler kmod \
      clang llvm libclang-dev libbpf-dev cmake pkg-config xz-utils zstd bc perl which sed && \
    rm -rf /var/lib/apt/lists/* && \
    useradd -m -o -u 1000 builder

# OpenWrt refuses/struggles to build as root; run as uid 1000.
USER builder
WORKDIR /build
