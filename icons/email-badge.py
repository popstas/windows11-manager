"""Значок inbox'ов почты (email, email-home): синий круг с белой обводкой,
внутри белый конверт. Тот же размер, круг и кадры .ico, что у coord-badge и
head-badge; на 16 px конверт читается как прямоугольник с «галочкой» клапана.
Рисуется в 256 px и сжимается в кадры .ico.

    python3 icons/email-badge.py   # пишет icons/email-badge.ico рядом

Нужен Pillow. Рисунок свой, без чужих наборов.
"""
from pathlib import Path
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
BIG = 256
BLUE = (0, 112, 214, 255)
WHITE = (255, 255, 255, 255)
SIZES = [(16, 16), (20, 20), (24, 24), (32, 32), (48, 48), (64, 64), (256, 256)]


def draw():
    im = Image.new('RGBA', (BIG, BIG), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.ellipse((0, 0, BIG - 1, BIG - 1), fill=WHITE)
    d.ellipse((18, 18, BIG - 19, BIG - 19), fill=BLUE)
    # конверт: белый прямоугольник со скруглением и синий клапан-галочка
    x0, y0, x1, y1 = 56, 84, 200, 172
    d.rounded_rectangle((x0, y0, x1, y1), radius=10, fill=WHITE)
    d.line([(x0 + 8, y0 + 8), (128, 138), (x1 - 8, y0 + 8)], fill=BLUE, width=14, joint='curve')
    return im


if __name__ == '__main__':
    draw().save(HERE / 'email-badge.ico', sizes=SIZES)
