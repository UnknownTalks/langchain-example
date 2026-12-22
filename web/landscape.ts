// Панорама лагеря. Рисуем в низком разрешении, чтобы сохранить пиксельные края.
export function landscape(canvas: HTMLCanvasElement | null) {
  if (!canvas) return;
  const ctx = canvas.getContext("2d")!;
  canvas.width = 332;
  canvas.height = 92;
  let seed = 41;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  function box(x: number, y: number, w: number, h: number, color: string) {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }
  const sky = ctx.createLinearGradient(0, 0, 0, 72);
  sky.addColorStop(0, "#94c5ff");
  sky.addColorStop(0.7, "#f7e7d0");
  sky.addColorStop(1, "#ffccad");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 332, 92);
  for (let y = -12; y <= 12; y++) {
    const w = Math.round(Math.sqrt(152 - y * y));
    box(227 - w, 26 + y, w * 2, 1, "#fff8d5");
  }
  for (const [x, y, w] of [[88, 27, 24], [199, 16, 8], [284, 12, 14], [246, 30, 18], [157, 38, 22]]) {
    for (let i = 0; i < 10; i++) {
      box(x + random() * w, y - i % 4, w * random() + 2, 1 + i % 4, "#fff8e8d9");
    }
    box(x - 5, y + 1, 2 * w, 1, "#fff8e8a8");
  }
  // Дальние хребты, заснеженные вершины и тёмные склоны.
  function ridge(points: number[][], colors: string[], snowy = false) {
    for (let i = 1; i < points.length; i++) {
      const [x0, y0] = points[i - 1], [x1, y1] = points[i];
      const up = y1 < y0;
      let noise = 0;
      for (let x = x0; x < x1; x++) {
        noise = noise * 0.8 + random() * 2 - 1;
        const y = Math.round(y0 + (y1 - y0) * (x - x0) / (x1 - x0) + noise);
        const shade = up ? colors[0] : colors[1];
        box(x, y, 1, 68 - y, shade);
        if (!snowy) continue;
        const snow = Math.max(0, 10 - (y - Math.min(y0, y1)) * 0.6 + noise * 2);
        box(x, y, 1, snow, up ? "#fff6ee" : "#bcd8ff");
        for (let j = 0; j < 5; j++) {
          const offset = Math.round(random() * 18);
          box(x, y + offset + snow, 1, random() * 4, up ? "#89aff7" : "#567edf");
        }
      }
    }
  }
  ridge([[0, 62], [116, 35], [142, 46], [170, 29], [216, 50], [246, 33], [276, 45], [332, 17]], ["#abcafa", "#9ebff4"]);
  ridge([[0, 63], [102, 52], [135, 32], [142, 36], [170, 14], [192, 34], [197, 31],
    [227, 53], [241, 46], [274, 21], [302, 41], [328, 30], [332, 35]], ["#a5c7ff", "#6b95ea"], true);
  ridge([[0, 64], [106, 56], [150, 43], [168, 48], [192, 42], [227, 57], [266, 44],
    [292, 49], [332, 24]], ["#608ce3", "#517ddd"]);
  box(0, 67, 332, 25, "#81c5fb");
  for (let i = 0; i < 200; i++) {
    const y = random() * 25;
    box(random() * 300, 67 + y, random() * 12, 1, i % 2 ? "#b3ddff" : "#74b1f3");
    box(227 + (random() - 0.5) * (14 + y), 67 + y, random() * 7, 1, "#ffe8c8");
  }
  function pine(x: number, y: number, h: number, color: string) {
    box(x, y - h, 1, h, color);
    for (let i = 2; i < h * 0.91; i++) {
      const width = Math.round(i * 0.16 * (0.65 + random() * 0.6));
      box(x - width, y - h + i, 2 * width + 1, 1, color);
    }
  }
  for (let x = 0; x < 332; x++) {
    const h = Math.round(Math.abs(x - 219) * 0.16 + 2 * Math.cos(x * 0.09));
    box(x, 66 - h, 1, h + 2, "#365fc1");
    pine(x, 67 - h, random() * (h * 0.35 + 3), "#365fc1");
    if (x > 248 || x < 195) {
      const top = 74 - Math.abs(x - 222) * 0.14;
      box(x, top, 1, 72 - top, "#254995");
      pine(x, top, random() * (Math.abs(x - 222) * 0.15 + 3), "#254995");
    }
  }
  for (let x = 230; x < 332; x++) {
    const y = 87 - (x - 230) * 0.17 + Math.cos(x / 8) * 2;
    box(x, y, 1, 95 - y, "#102e66");
    box(x, y, 1, random() * 3, "#20659a");
    if (x % 6 === 0) pine(x, y, 6 + random() * (x > 296 ? 34 : 18), "#163670");
  }
  // Домик с тёплыми окнами.
  box(266, 63, 26, 15, "#612e3e");
  box(266, 64, 13, 14, "#d86736");
  box(284, 52, 3, 10, "#702f3c");
  for (let i = 0; i < 13; i++) {
    box(272 - i, 53 + i, 16 + i * 2, 1, "#ff873c");
    box(272 - i, 53 + i, i * 2, 1, "#632a3d");
    box(272 - i, 53 + i, 2, 1, "#ffca62");
    box(274 + i, 53 + i, 14, 1, i % 3 ? "#f4612c" : "#ff963e");
  }
  for (const x of [268, 275, 282, 288]) box(x, 68, 3, 5, "#ffdd71");
  box(272, 71, 2, 7, "#44223a");
  for (const [x, h] of [[305, 44], [316, 29], [328, 64], [259, 25], [302, 20], [293, 13]]) {
    pine(x, 85, h, "#112959");
  }
  for (const [x, y] of [[189, 14], [196, 11], [201, 17]]) {
    box(x - 2, y, 2, 1, "#3157a0");
    box(x + 1, y, 2, 1, "#3157a0");
    box(x, y + 1, 1, 1, "#3157a0");
  }
}
