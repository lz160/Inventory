const page = { width: 841.89, height: 595.28 };
const encoder = new TextEncoder();

export function singlePageAttendancePdf(image: Uint8Array, width: number, height: number): Blob {
  const commands = `q ${page.width} 0 0 ${page.height} 0 0 cm /Table Do Q\n`;
  const objects: (string | Uint8Array)[][] = [
    ['<< /Type /Catalog /Pages 2 0 R >>'],
    ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.width} ${page.height}] /Resources << /XObject << /Table 4 0 R >> >> /Contents 5 0 R >>`],
    [`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.length} >>\nstream\n`, image, '\nendstream'],
    [`<< /Length ${commands.length} >>\nstream\n${commands}endstream`],
  ];
  const parts: ArrayBuffer[] = [];
  let length = 0;
  const append = (value: string | Uint8Array) => {
    const bytes = typeof value === 'string' ? encoder.encode(value) : Uint8Array.from(value);
    parts.push(bytes.buffer);
    length += bytes.length;
  };
  append('%PDF-1.4\n');
  const offsets = objects.map((object, index) => {
    const offset = length;
    append(`${index + 1} 0 obj\n`);
    object.forEach(append);
    append('\nendobj\n');
    return offset;
  });
  const xref = length;
  append(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
  for (const offset of offsets) append(`${String(offset).padStart(10, '0')} 00000 n \n`);
  append(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

export function attendanceCompany(storeName: string): string {
  const normalized = storeName.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '');
  if (normalized === 'dolnykubin') return 'Z trading, s.r.o.';
  if (normalized === 'namestovo') return 'Yezi s.r.o.';
  return storeName;
}

export async function downloadAttendancePdf(table: HTMLTableElement, title: string, month: string, company: string) {
  await document.fonts?.ready;
  const canvas = document.createElement('canvas');
  canvas.width = 3508;
  canvas.height = 2480;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('PDF canvas unavailable');
  ctx.scale(canvas.width / page.width, canvas.height / page.height);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, page.width, page.height);
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 15px sans-serif';
  ctx.fillText(company, 20, 27);
  ctx.font = '10px sans-serif';
  ctx.fillText(`${title} · ${month}`, 20, 42);

  const rows = [...table.rows];
  const rowUnits = rows.map(row => Math.max(1, ...[...row.cells].map(cell => cell.querySelectorAll('[data-attendance-status]').length)));
  const unitHeight = (page.height - 70) / rowUnits.reduce((total, units) => total + units, 0);
  const width = page.width - 40;
  const columns = rows[0].cells.length;
  const firstWidth = columns > 1 ? 103 : width;
  const otherWidth = (width - firstWidth) / Math.max(1, columns - 1);
  const colors = {
    present: ['#dcfce7', '#14532d'],
    sick: ['#fef9c3', '#713f12'],
    leave: ['#fee2e2', '#7f1d1d'],
  } as const;

  let y = 50;
  ctx.lineWidth = 0.35;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  rows.forEach((row, rowIndex) => {
    const height = rowUnits[rowIndex] * unitHeight;
    const heading = row.parentElement?.tagName !== 'TBODY';
    let x = 20;
    [...row.cells].forEach((cell, index) => {
      const cellWidth = index ? otherWidth : firstWidth;
      ctx.fillStyle = heading ? '#f1f5f9' : index ? '#ffffff' : '#f8fafc';
      ctx.fillRect(x, y, cellWidth, height);
      ctx.strokeStyle = '#cbd5e1';
      ctx.strokeRect(x, y, cellWidth, height);
      const statuses = [...cell.querySelectorAll<HTMLElement>('[data-attendance-status]')];
      const size = Math.min(9, unitHeight * 0.7);
      ctx.font = `${heading ? 'bold ' : ''}${size}px sans-serif`;
      if (statuses.length) {
        statuses.forEach((status, statusIndex) => {
          const [background, foreground] = colors[status.dataset.attendanceStatus as keyof typeof colors];
          const top = y + (height - statuses.length * unitHeight) / 2 + statusIndex * unitHeight;
          ctx.fillStyle = background;
          ctx.fillRect(x + 1, top + 0.6, Math.max(0, cellWidth - 2), unitHeight - 1.2);
          ctx.fillStyle = foreground;
          ctx.fillText((status.dataset.pdfText ?? status.textContent).trim(), x + cellWidth / 2, top + unitHeight / 2, Math.max(1, cellWidth - 4));
        });
      } else {
        const text = (cell.dataset.pdfText ?? cell.textContent).trim();
        ctx.fillStyle = text === '—' ? '#64748b' : '#0f172a';
        ctx.fillText(text, x + cellWidth / 2, y + height / 2, Math.max(1, cellWidth - 4));
      }
      x += cellWidth;
    });
    y += height;
  });

  const image = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PDF image unavailable')), 'image/jpeg', 0.95);
  });
  const pdf = singlePageAttendancePdf(new Uint8Array(await image.arrayBuffer()), canvas.width, canvas.height);
  const url = URL.createObjectURL(pdf);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${month} ${company.replace(/[\\/:*?"<>|]/g, '-')}.pdf`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
