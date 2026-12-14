const text = 'SYNTHETIC TEST AGREEMENT. NO CONTRACT, PAYMENT OR TRAINING ACCESS.';
const content = `BT /F1 12 Tf 35 740 Td (${text}) Tj ET\n`;
const objects = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  `<< /Length ${content.length} >>\nstream\n${content}endstream`,
];
let pdf = '%PDF-1.4\n';
const offsets = objects.map((object, index) => {
  const offset = pdf.length;
  pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  return String(offset).padStart(10, '0') + ' 00000 n \n';
});
const xref = pdf.length;
pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
export const sandboxPdf = Buffer.from(pdf, 'ascii');

export function captureMailer(db) {
  return async (message, id) => {
    if (!message.to.endsWith('@example.test')) throw new Error('Sandbox mail accepts synthetic recipients only');
    await db.query('INSERT INTO bb_sandbox_mail (id,message) VALUES ($1,$2) ON CONFLICT DO NOTHING',
      [id, JSON.stringify(message)]);
    return id;
  };
}
