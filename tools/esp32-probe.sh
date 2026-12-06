shopt -s nullglob
for node in /dev/ttyUSB* /dev/ttyACM*; do
    dir=$(readlink -f "/sys/class/tty/$(basename "$node")/device") || continue
    while [[ "$dir" == /sys/* ]]; do
        if [[ -r "$dir/idVendor" && -r "$dir/idProduct" &&
              $(< "$dir/idVendor") == 10c4 && $(< "$dir/idProduct") == ea60 ]]; then
            printf '%s\n' "$node"
            break
        fi
        dir=$(dirname "$dir")
    done
done
