# ✍️ Handwriting Alphabet

Photograph **one sentence** you wrote by hand and get your **entire alphabet** (A–Z, a–z), even
for letters that weren't in the sentence. Works on phones, uses the camera, and runs entirely in
the browser. Photos never leave the device.

## How it works

1. **Capture**: live camera (`getUserMedia`, rear camera) or pick/take a photo.
2. **Segment**: adaptive thresholding handles uneven lighting, the page is auto-deskewed, and
   connected pieces are grouped into letters (i/j dots, broken strokes). Word gaps are matched to
   the words you typed, and joined or cursive letters are split by dynamic programming against the
   expected letter widths.
3. **Review**: tap any box to relabel, merge, split or ignore it.
4. **Learn your style**: slant, stroke weight, letter width, x-height / ascender / capital /
   descender ratios, letter spacing and ink colour are all measured from your writing.
5. **Build the alphabet**. Each letter comes from one of three sources:
   - 🟢 **from your photo**: your real letter image.
   - 🔵 **transformed from your letters**: mirror/rotation relatives (b↔d↔p↔q, n↔u, M↔W) and
     case relatives (c↔C, o↔O, s↔S, v, w, x, z, u, l↔I), made from your actual ink. The slant is
     kept and the pen width is corrected.
   - 🟠 **generated in your style**: a skeleton letter drawn with your measured slant, weight,
     proportions and ink, plus natural wobble and pressure variation.
6. Fine-tune with sliders, download the alphabet as a PNG, write any text in your handwriting, and
   save your profile on the device.

## Deploy to GitHub Pages

The camera needs HTTPS, which GitHub Pages provides.

```bash
git add . && git commit -m "Handwriting alphabet generator"
git branch -M main
git remote add origin https://github.com/<you>/handwriting-alphabet.git
git push -u origin main
```

Then on GitHub: **Settings → Pages → Build and deployment → Source: Deploy from a branch →
`main` / `(root)` → Save**. After a minute, open `https://<you>.github.io/handwriting-alphabet/`
on your phone and allow camera access when asked.

There's no build step: it's plain HTML/CSS/JS modules (`.nojekyll` is included).

## Local testing

```bash
python3 -m http.server 8000   # then open http://localhost:8000
```
On a phone the camera button needs HTTPS. Over plain http on a LAN address, use "Choose photo",
which on phones also offers "Take Photo".

## Tips for best results
- Plain unlined paper, dark pen, even light, clear spaces between words.
- Printed handwriting segments most reliably; cursive works but may need a few fixes in step 3.
- A pangram ("The quick brown fox jumps over the lazy dog") gives 100% real letters.
