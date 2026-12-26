#!/bin/sh
# Corre eco.py en una red aislada con una IPv4 privada (hace falta root), para no buscar en la red de verdad.
cd "$(dirname "$0")/.." && exec unshare -n sh -ec 'ip link set lo up
ip link add d0 type veth peer name d1; ip addr add 192.168.77.2/24 dev d0
ip link set d0 up; ip link set d1 up; ip route add default dev d0
exec python3 test/eco.py'
