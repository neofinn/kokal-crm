#!/usr/bin/env bash
# One command to set up this CRM on a fresh Ubuntu / Debian server:  sudo bash install.sh
exec bash "$(cd "$(dirname "$0")" && pwd)/deploy/install.sh" "$@"
