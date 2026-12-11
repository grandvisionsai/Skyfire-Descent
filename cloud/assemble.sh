#!/usr/bin/env bash
# Join the cloud-rendered 4K segments, lay in the soundtrack, check the result and make the 1080p copy.
#   bash cloud/assemble.sh        (run from the project folder)
set -euo pipefail
SEG=${SEG:-out/modal4k}
WAV=${WAV:-out/snap_r2/out/soundtrack_dc.wav}
K4=${K4:-skyfire-final-cut-4k.mp4}
HD=${HD:-skyfire-final-cut-1080p.mp4}

count() { ffprobe -v error -select_streams v:0 -count_packets -show_entries stream=nb_read_packets -of csv=p=0 "$1" | tr -d '\r,'; }

total=0
: > "$SEG/list.txt"
for f in "$SEG"/s*.mp4; do
  total=$((total + $(count "$f")))
  echo "file '$(basename "$f")'" >> "$SEG/list.txt"
done
echo "segments: $(wc -l < "$SEG/list.txt"), frames: $total (expect 7416)"
[ "$total" -eq 7416 ] || { echo "FRAMES MISSING"; exit 1; }

ffmpeg -v error -y -f concat -safe 0 -i "$SEG/list.txt" -c copy "$SEG/picture.mp4"
ffmpeg -v error -y -i "$SEG/picture.mp4" -i "$WAV" -c:v copy -c:a aac -b:a 320k -ar 48000 -movflags +faststart -shortest "$K4"
echo "4K master written: $(count "$K4") frames"

ffmpeg -v error -y -i "$K4" -vf "scale=1920:1080:flags=lanczos" -c:v libx264 -preset slow -crf 18 -pix_fmt yuv420p \
  -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv -c:a copy -movflags +faststart "$HD"
echo "1080p written: $(count "$HD") frames"
ls -l "$K4" "$HD"
