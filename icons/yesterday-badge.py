"""Значок inbox'а утреннего разбора вчерашнего (yesterday): янтарный круг с
белой обводкой, внутри белое солнце на горизонте (рассвет). Тот же размер,
круг и кадры .ico, что у coord-badge и head-badge. Рисуется в 256 px и
сжимается в кадры .ico.

    python3 icons/yesterday-badge.py   # пишет icons/yesterday-badge.ico рядом

Нужен Pillow. Рисунок свой, без чужих наборов.
"""
import math
from pathlib import Path
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
BIG = 256
AMBER = (230, 150, 0, 255)
WHITE = (255, 255, 255, 255)
SIZES = [(16, 16), (20, 20), (24, 24), (32, 32), (48, 48), (64, 64), (256, 256)]


def draw():
    im = Image.new('RGBA', (BIG, BIG), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.ellipse((0, 0, BIG - 1, BIG - 1), fill=WHITE)
    d.ellipse((18, 18, BIG - 19, BIG - 19), fill=AMBER)
    cx, hy = 128, 160          # центр солнца на линии горизонта
    # половина солнца над горизонтом (пирислайс 180-360° = верхняя половина)
    d.pieslice((cx - 46, hy - 46, cx + 46, hy + 46), 180, 360, fill=WHITE)
    # лучи вверх веером
    for deg in (-90, -45, -135, -20, -160):
        a = math.radians(deg)
        d.line([(cx + math.cos(a) * 62, hy + math.sin(a) * 62), (cx + math.cos(a) * 88, hy + math.sin(a) * 88)], fill=WHITE, width=12)
    # горизонт
    d.rounded_rectangle((52, hy + 14, 204, hy + 26), radius=6, fill=WHITE)
    return im


if __name__ == '__main__':
    draw().save(HERE / 'yesterday-badge.ico', sizes=SIZES)
