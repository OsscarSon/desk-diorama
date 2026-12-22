/**
 * Compose a vintage cotton-rag postcard PNG around a captured scene frame.
 * Pure Canvas 2D — zero backend or external assets required.
 */
export async function composeVintagePostcard(
  frameDataUrl: string,
  title: string,
  subtitle: string
): Promise<string> {
  const img = new Image();
  img.decoding = 'async';

  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('Failed to load captured frame'));
    img.src = frameDataUrl;
  });

  const W = 1280;
  const H = 860;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return frameDataUrl;

  // Warm archival cotton paper backdrop
  ctx.fillStyle = '#f3ede0';
  ctx.fillRect(0, 0, W, H);

  // Subtle paper fiber grain
  let seed = 9012;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  ctx.fillStyle = 'rgba(110, 92, 68, 0.035)';
  for (let i = 0; i < 2200; i++) {
    const x = rand() * W;
    const y = rand() * H;
    ctx.fillRect(x, y, 2, 1.5);
  }

  // Outer deckle hairline border
  ctx.strokeStyle = 'rgba(84, 72, 58, 0.24)';
  ctx.lineWidth = 2;
  ctx.strokeRect(22, 22, W - 44, H - 44);

  // Photo frame geometry
  const frameX = 56;
  const frameY = 56;
  const frameW = W - 112;
  const frameH = 640;

  // Soft photo shadow
  ctx.save();
  ctx.shadowColor = 'rgba(38, 30, 22, 0.16)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  ctx.fillStyle = '#181614';
  ctx.fillRect(frameX, frameY, frameW, frameH);
  ctx.restore();

  // Cover-fit image inside frame
  const imgAspect = img.naturalWidth / Math.max(1, img.naturalHeight);
  const frameAspect = frameW / frameH;
  let sx = 0;
  let sy = 0;
  let sw = img.naturalWidth;
  let sh = img.naturalHeight;
  if (imgAspect > frameAspect) {
    sw = img.naturalHeight * frameAspect;
    sx = (img.naturalWidth - sw) / 2;
  } else {
    sh = img.naturalWidth / frameAspect;
    sy = (img.naturalHeight - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, frameX, frameY, frameW, frameH);

  // Inner warm vignette & hairline
  ctx.strokeStyle = 'rgba(255, 250, 240, 0.32)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(frameX + 8, frameY + 8, frameW - 16, frameH - 16);

  // Perforated vintage stamp (bottom-right)
  const stampW = 92;
  const stampH = 110;
  const stampX = W - 152;
  const stampY = 720;

  ctx.save();
  ctx.fillStyle = '#faf6ed';
  ctx.shadowColor = 'rgba(40, 32, 22, 0.15)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  ctx.fillRect(stampX, stampY, stampW, stampH);
  ctx.restore();

  // Perforation dots around stamp
  ctx.fillStyle = '#f3ede0';
  for (let x = stampX + 6; x <= stampX + stampW - 6; x += 10) {
    ctx.beginPath();
    ctx.arc(x, stampY, 2.5, 0, Math.PI * 2);
    ctx.arc(x, stampY + stampH, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let y = stampY + 6; y <= stampY + stampH - 6; y += 10) {
    ctx.beginPath();
    ctx.arc(stampX, y, 2.5, 0, Math.PI * 2);
    ctx.arc(stampX + stampW, y, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Stamp inner print
  ctx.fillStyle = '#8b4b38';
  ctx.fillRect(stampX + 10, stampY + 10, stampW - 20, stampH - 20);
  ctx.strokeStyle = 'rgba(245, 233, 210, 0.65)';
  ctx.lineWidth = 1;
  ctx.strokeRect(stampX + 14, stampY + 14, stampW - 28, stampH - 28);
  ctx.fillStyle = '#f6ebda';
  ctx.font = '600 13px "Noto Serif SC", "PingFang SC", Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText('微景', stampX + stampW / 2, stampY + 50);
  ctx.font = '500 11px Georgia, serif';
  ctx.fillText('80¢', stampX + stampW / 2, stampY + 76);

  // Circular postmark ink seal
  const now = new Date();
  const dateStr = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}`;
  const markX = stampX - 54;
  const markY = stampY + 54;
  ctx.save();
  ctx.translate(markX, markY);
  ctx.rotate(-0.18);
  ctx.strokeStyle = 'rgba(62, 54, 48, 0.56)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(0, 0, 38, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, 29, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = 'rgba(62, 54, 48, 0.66)';
  ctx.font = '600 10px ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.fillText('DESK DIORAMA', 0, -10);
  ctx.font = '700 11px ui-monospace, monospace';
  ctx.fillText(dateStr, 0, 4);
  ctx.font = '500 9px "PingFang SC", sans-serif';
  ctx.fillText('桌边展馆', 0, 18);

  // Wavy cancellation lines
  ctx.beginPath();
  for (let i = 0; i < 3; i++) {
    const yy = -12 + i * 12;
    ctx.moveTo(42, yy);
    ctx.bezierCurveTo(60, yy - 5, 78, yy + 5, 98, yy);
  }
  ctx.stroke();
  ctx.restore();

  // Left-aligned postcard caption
  ctx.textAlign = 'left';
  ctx.fillStyle = '#29221c';
  ctx.font = '600 32px "Noto Serif SC", "Songti SC", "PingFang SC", serif';
  ctx.fillText(title, 62, 766);

  ctx.fillStyle = '#6c5f52';
  ctx.font = '400 15px Georgia, "Times New Roman", serif';
  ctx.fillText(`${subtitle}  ·  桌面微景观与视觉展馆`, 64, 800);

  return canvas.toDataURL('image/png');
}
