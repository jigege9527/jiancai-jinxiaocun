import { execFile } from 'node:child_process';
import path from 'node:path';

export const threePartPrinter = 'Jolimark 24-pin printer';
const fitsPage = item => item && Number.isFinite(item.x) && Number.isFinite(item.y) &&
  Number.isFinite(item.w) && Number.isFinite(item.h) &&
  item.x >= 0 && item.y >= 0 && item.w > 0 && item.h > 0 &&
  item.x + item.w <= 210.25 && item.y + item.h <= 92.8;

export function validThreePartPages(pages) {
  return Array.isArray(pages) && pages.length >= 1 && pages.length <= 200 && pages.every(page =>
    page && Array.isArray(page.cells) && page.cells.length >= 12 && page.cells.length <= 30 &&
    page.cells.every(fitsPage) &&
    Array.isArray(page.text) && page.text.length >= 8 && page.text.length <= 160 &&
    page.text.every(run => fitsPage(run) && typeof run.value === 'string' &&
      run.value.length <= 500 && run.size >= 1.5 && run.size <= 8 && typeof run.bold === 'boolean'));
}

export function queueThreePartPrint(root, job) {
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32',
    'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = path.join(root, 'scripts', 'print-three-part.ps1');
  return new Promise((resolve, reject) => {
    const child = execFile(executable, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', script],
      { windowsHide: true, timeout: 45000, maxBuffer: 65536 }, (error, stdout, stderr) => {
        if (error) {
          const detail = stderr.trim().split(/\r?\n/)[0];
          if (error.killed) return reject(new Error('等待打印队列超时，请查看队列后再决定是否重打。'));
          if (detail.startsWith('Paper mismatch:')) return reject(new Error('驱动未接受 210 × 93 mm 纸型，请检查针式打印机的纸张设置。'));
          if (detail.includes('printable area')) return reject(new Error('内容超出针式打印机的可打印范围，请检查预览。'));
          if (detail.includes('unavailable')) return reject(new Error('找不到 Jolimark 针式打印机，请检查 Windows 打印机列表。'));
          return reject(new Error('提交打印失败，请检查 Jolimark 打印机连接和打印队列。'));
        }
        if (stdout.trim() !== '{"ok":true}') return reject(new Error('打印队列未确认，请查看队列后再决定是否重打。'));
        resolve();
      });
    child.stdin.on('error', () => { /* The process callback reports submission failures. */ });
    child.stdin.end(JSON.stringify(job), 'utf8');
  });
}
