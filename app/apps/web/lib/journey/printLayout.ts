// The printed checklist (/journey/checklist) on ONE page, Letter or A4, however large the text is set on screen
// (A1-M15). Every size is in pt, so the on-screen text size (rem) has no effect on paper. Nothing is under 9pt.
//
// Height of a full sheet (7 steps, 15 tasks), in pt, adding up the constants below:
//   title                     18 + 4 below                       =  22
//   status, two lines         2 x 13 + 3 above                   =  29
//   list margin               6                                  =   6
//   7 steps, each             head 14 + idea 2 x 12 (two lines)
//                             + padding 2 x 3 + border 1.5 + gap 4 + 3 above the tasks  = 52.5, so 7 x 52.5 = 367.5
//   15 tasks, each            13 line + 2 gap                    = 15, so 15 x 15 = 225
//   footer                    6 above + 12                       =  18
//   spare for wrapped lines   2 lines x 13                       =  26
// Total 693.5pt (about 245mm), against 11in less 2 x 12mm = 255.4mm on Letter and 297mm less 24mm = 273mm on A4.
// The test (tests/a39-member-print.test.ts) computes this from the constants and compares it with both papers.

export const PRINT = {
  marginMm: 12,
  title: { size: 14, line: 18, below: 4 },
  status: { size: 10, line: 13, lines: 2, above: 3 },
  listAbove: 6,
  stepCount: 7,
  taskCount: 15,
  step: { headSize: 11, headLine: 14, ideaSize: 9.5, ideaLine: 12, ideaLines: 2, padding: 3, border: 1.5, gap: 4, tasksAbove: 3 },
  task: { size: 10, line: 13, gap: 2 },
  footer: { size: 9, line: 12, above: 6 },
  spareLines: 2,
  boxSize: 11,
} as const;

export const MM_PER_PT = 25.4 / 72;
export const PAPER_MM = { a4: 297, letter: 11 * 25.4 } as const;

/** The height of a full sheet in pt, from the constants above. */
export function printHeightPt(p: typeof PRINT = PRINT): number {
  const title = p.title.line + p.title.below;
  const status = p.status.line * p.status.lines + p.status.above;
  const step = p.step.headLine + p.step.ideaLine * p.step.ideaLines + p.step.padding * 2 + p.step.border + p.step.gap + p.step.tasksAbove;
  const tasks = p.task.line + p.task.gap;
  const footer = p.footer.above + p.footer.line;
  return title + status + p.listAbove + p.stepCount * step + p.taskCount * tasks + footer + p.spareLines * p.task.line;
}

/** The printable height of a paper (mm) in pt, after the page margins. */
export function printableHeightPt(paperMm: number, p: typeof PRINT = PRINT): number {
  return (paperMm - 2 * p.marginMm) / MM_PER_PT;
}

const s = PRINT.step;
export const PRINT_CSS = `@media print { nav, header, aside, footer, .no-print { display: none !important; } body { background: #fff; color: #000; } [data-app-shell] { min-height: 0 !important; background: #fff !important; } #main { max-width: none !important; padding: 0 !important; margin: 0 !important; } `
  + `.print-sheet { max-width: none !important; padding: 0 !important; margin: 0 !important; border-radius: 0 !important; box-shadow: none !important; color: #000; font-size: ${PRINT.status.size}pt; line-height: ${PRINT.status.line}pt; } `
  + `.print-sheet h1 { font-size: ${PRINT.title.size}pt !important; line-height: ${PRINT.title.line}pt !important; margin: 0 0 ${PRINT.title.below}pt !important; } `
  + `.print-sheet [data-checklist-status] { margin: ${PRINT.status.above}pt 0 0 !important; gap: 0 !important; } `
  + `.print-sheet [data-checklist-status] p { font-size: ${PRINT.status.size}pt !important; line-height: ${PRINT.status.line}pt !important; } `
  + `.print-sheet ol { margin: ${PRINT.listAbove}pt 0 0 !important; gap: ${s.gap}pt !important; } `
  + `.print-card { break-inside: avoid; border: ${s.border}pt solid #000 !important; border-radius: 0 !important; box-shadow: none !important; padding: ${s.padding}pt 6pt !important; margin: 0 !important; } `
  + `.print-card .flex { gap: 6pt !important; } `
  + `.print-card h2 { font-size: ${s.headSize}pt !important; line-height: ${s.headLine}pt !important; margin: 0 !important; } `
  + `.print-card .t-body { font-size: ${PRINT.task.size}pt !important; line-height: ${PRINT.task.line}pt !important; } `
  + `.print-card h2 + p { font-size: ${s.ideaSize}pt !important; line-height: ${s.ideaLine}pt !important; margin: 0 !important; } `
  + `.print-card > ul, .print-card > p { margin: ${s.tasksAbove}pt 0 0 !important; padding-left: ${PRINT.boxSize + 6}pt !important; gap: ${PRINT.task.gap}pt !important; } `
  + `.print-card > ul > li { gap: 6pt !important; } `
  + `.print-box { border: 1.25pt solid #000 !important; background: transparent !important; width: ${PRINT.boxSize}pt !important; height: ${PRINT.boxSize}pt !important; margin: 1pt 0 0 !important; font-size: ${PRINT.footer.size}pt !important; line-height: 1 !important; } `
  + `.print-sheet > p:last-child { margin: ${PRINT.footer.above}pt 0 0 !important; font-size: ${PRINT.footer.size}pt !important; line-height: ${PRINT.footer.line}pt !important; } `
  + `@page { margin: ${PRINT.marginMm}mm; } }`;
