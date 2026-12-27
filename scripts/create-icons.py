"""Regenerate committed Android icons; optional local dependency: Pillow."""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1] / 'android/app/src/main/res'
RED = '#d43c33'

def icon(size, foreground=False):
    scale = 4
    image = Image.new('RGBA', (size * scale, size * scale), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    def rect(box, color, radius=0):
        coords = [round(x * size * scale / 192) for x in box]
        draw.rounded_rectangle(coords, radius=round(radius * size * scale / 192), fill=color)
    if not foreground:
        rect((0, 0, 192, 192), RED, 42)
    # Keep adaptive foreground inside Android's circular safe area.
    f = 0.7 if foreground else 1
    def transform(box):
        return [96 + (v - 96) * f for v in box]
    rect(transform((49, 48, 143, 144)), 'white', 9)
    for y, end in ((74, 120), (96, 120), (118, 100)):
        rect(transform((70, y - 3, end, y + 3)), RED, 3)
    return image.resize((size, size), Image.Resampling.LANCZOS)

for dpi, size in [('mdpi', 48), ('hdpi', 72), ('xhdpi', 96), ('xxhdpi', 144), ('xxxhdpi', 192)]:
    folder = ROOT / ('mipmap-' + dpi)
    for name in ('ic_launcher', 'ic_launcher_round'):
        icon(size).save(folder / (name + '.png'))
    icon(round(size * 108 / 48), True).save(folder / 'ic_launcher_foreground.png')
for target in ROOT.glob('drawable*/splash.png'):
    with Image.open(target) as previous:
        width, height = previous.size
    splash = Image.new('RGB', (width, height), '#f8f8f8')
    logo = icon(max(32, min(width, height) // 5))
    splash.paste(logo, ((width - logo.width) // 2, (height - logo.height) // 2), logo)
    splash.save(target)
(ROOT / 'drawable-v24/ic_launcher_foreground.xml').write_text('''<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">
    <path android:fillColor="#FFFFFF" android:pathData="M36,35 L72,35 Q75,35 75,38 L75,73 L36,73 Q33,73 33,70 L33,38 Q33,35 36,35 Z"/>
    <path android:strokeColor="#d43c33" android:strokeWidth="3" android:strokeLineCap="round" android:pathData="M43,46 L65,46 M43,55 L65,55 M43,64 L57,64"/>
</vector>
''', encoding='utf-8')
(ROOT / 'values/ic_launcher_background.xml').write_text('''<?xml version="1.0" encoding="utf-8"?>
<resources><color name="ic_launcher_background">#d43c33</color></resources>
''', encoding='utf-8')
print('Updated launcher icons and splash images')
