"""Generate the Codemote-Whisper CW monogram extension icons."""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont


OUTPUT_DIR = Path(__file__).resolve().parent
CANVAS_SIZE = 1024
SCALE = CANVAS_SIZE / 128


def scaled(value: float) -> int:
    return round(value * SCALE)


def load_font(size: float) -> ImageFont.FreeTypeFont:
    for candidate in (
        r"C:\\Windows\\Fonts\\segoeuib.ttf",
        r"C:\\Windows\\Fonts\\arialbd.ttf",
    ):
        path = Path(candidate)
        if path.exists():
            return ImageFont.truetype(str(path), scaled(size))
    return ImageFont.load_default(size=scaled(size))


def build_master() -> Image.Image:
    canvas = Image.new("RGBA", (CANVAS_SIZE, CANVAS_SIZE), (0, 0, 0, 0))
    shadow = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    shadow_draw = ImageDraw.Draw(shadow)
    shadow_draw.rounded_rectangle(
        (scaled(9), scaled(12), scaled(119), scaled(122)),
        radius=scaled(29),
        fill=(27, 27, 30, 118),
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(scaled(5)))
    canvas.alpha_composite(shadow)

    mark = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    mark_draw = ImageDraw.Draw(mark)
    mark_draw.rounded_rectangle(
        (scaled(6), scaled(6), scaled(122), scaled(122)),
        radius=scaled(29),
        fill=(31, 32, 36, 255),
    )
    mark_draw.rounded_rectangle(
        (scaled(7), scaled(7), scaled(121), scaled(121)),
        radius=scaled(28),
        outline=(255, 255, 255, 34),
        width=scaled(1.5),
    )
    canvas.alpha_composite(mark)

    draw = ImageDraw.Draw(canvas)
    font = load_font(48)
    text = "CW"
    box = draw.textbbox((0, 0), text, font=font, stroke_width=0)
    x = (CANVAS_SIZE - (box[2] - box[0])) // 2 - box[0]
    y = (CANVAS_SIZE - (box[3] - box[1])) // 2 - box[1] - scaled(2)
    draw.text((x, y), text, font=font, fill=(250, 249, 246, 255))
    return canvas


def main() -> None:
    master = build_master()
    for size in (16, 32, 48, 128):
        target = master.resize((size, size), Image.Resampling.LANCZOS)
        target.putalpha(target.getchannel("A").point(lambda value: 0 if value < 4 else value))
        target.save(OUTPUT_DIR / f"icon{size}.png", optimize=True)


if __name__ == "__main__":
    main()
