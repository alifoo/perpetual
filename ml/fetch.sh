#!/bin/sh
# Downloads what training needs into data/ (about 250 MB, plus 1.2 GB that didi.py reads without
# keeping). Needs curl, python3 and gh (signed in).
set -e
cd "$(dirname "$0")"
mkdir -p data/fonts data/gfonts data/text data/tatoeba data/hwrt

# Everyday sentences, CC BY 2.0 FR.
for l in por eng; do
  curl -fL -o data/tatoeba/$l.tsv.bz2 "https://downloads.tatoeba.org/exports/per_language/$l/${l}_sentences.tsv.bz2"
done

# Symbols people drew for Detexify (HWRT), ODbL.
curl -fL -o data/hwrt/2015-01-28-data.tar "https://zenodo.org/records/50022/files/2015-01-28-data.tar?download=1"

# Whole hands and figures from the UCI repository, CC BY 4.0.
mkdir -p data/uji data/pendigits
curl -fL -o data/uji/uji.zip "https://archive.ics.uci.edu/static/public/177/uji+pen+characters+version+2.zip"
curl -fL -o data/pendigits/pendigits.zip "https://archive.ics.uci.edu/static/public/81/pen+based+recognition+of+handwritten+digits.zip"
unzip -oq data/uji/uji.zip -d data/uji
unzip -oq data/pendigits/pendigits.zip -d data/pendigits
gzip -dc data/pendigits/pendigits-orig.tra.Z > data/pendigits/tra.txt
gzip -dc data/pendigits/pendigits-orig.tes.Z > data/pendigits/tes.txt

# Public-domain books: three in Portuguese, six in English.
for id in 55752 54829 55682 1342 11 1661 84 2701 98; do
  curl -fL -o data/text/$id.txt "https://www.gutenberg.org/cache/epub/$id/pg$id.txt"
done

# Single-line fonts, SIL OFL.
for f in EMSAllure EMSElfin EMSFelix EMSNixish EMSNixishItalic EMSReadability EMSReadabilityItalic EMSTech; do
  curl -fL -o data/fonts/$f.svg "https://gitlab.com/inkscape/extensions/-/raw/master/svg_fonts/$f.svg"
done

# Google Fonts' handwriting families that have the Latin alphabet, SIL OFL.
curl -fL "https://fonts.google.com/metadata/fonts" | python3 -c '
import json, sys
raw = sys.stdin.read()
skip = ("SC", "Arrows", "Dots", "Guides", "Kids", "Bonbon", "Swash", "Unicase")
for f in json.loads(raw[raw.index("{"):])["familyMetadataList"]:
    if f.get("category") == "Handwriting" and "latin" in f.get("subsets", []) and not any(s in f["family"] for s in skip):
        print(f["family"].replace(" ", "").lower())
' | while read -r dir; do
  f=$(gh api "repos/google/fonts/contents/ofl/$dir" --jq '[.[] | select(.name|endswith(".ttf")) | .name] | (map(select(test("Regular|\\["))) + .)[0] // empty' 2>/dev/null </dev/null) || continue
  [ -n "$f" ] && curl -sfL -o "data/gfonts/$dir.ttf" "https://raw.githubusercontent.com/google/fonts/main/ofl/$dir/$f"
done
