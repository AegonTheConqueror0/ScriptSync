/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 * 
 * Synchronized LRC (lyrics script) parser and compiler.
 * Supports standard format [mm:ss.xx] lyric-text.
 */

export interface LRCLine {
  id: string;
  time: number; // in seconds
  text: string;
}

/**
 * Format raw seconds to LRC string timestamp tags e.g., '01:23.45'
 */
export function formatLRCTime(seconds: number): string {
  if (isNaN(seconds) || seconds < 0) return "00:00.00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  const hundredths = Math.floor((seconds % 1) * 100);
  
  const mm = m.toString().padStart(2, "0");
  const ss = s.toString().padStart(2, "0");
  const xx = hundredths.toString().padStart(2, "0");
  
  return `${mm}:${ss}.${xx}`;
}

/**
 * Parse standard timestamp tag [mm:ss.xx] into absolute seconds
 */
export function parseTagTime(tag: string): number {
  const parts = tag.split(":");
  if (parts.length < 2) return 0;
  
  const minutes = parseFloat(parts[0]);
  const seconds = parseFloat(parts[1]);
  
  if (isNaN(minutes) || isNaN(seconds)) return 0;
  return minutes * 60 + seconds;
}

/**
 * Parses full LRC document text into structured lines
 */
export function parseLRC(rawText: string): LRCLine[] {
  const lines: LRCLine[] = [];
  const rawLines = rawText.split(/\r?\n/);
  
  // Standard LRC time tag RegExp: [01:23.45] or [01:23]
  const timeRegex = /\[(\d{2,}:[0-5]\d(?:\.\d+)?)]/g;
  
  let idCounter = 1;

  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    
    // Scan all matching time tags in this line
    const matches: string[] = [];
    let match;
    
    // Reset regex index
    timeRegex.lastIndex = 0;
    while ((match = timeRegex.exec(trimmed)) !== null) {
      matches.push(match[1]);
    }
    
    if (matches.length > 0) {
      // Extract the lyric content (strip the tags)
      const text = trimmed.replace(timeRegex, "").trim();
      
      for (const timeStr of matches) {
        const timeInSeconds = parseTagTime(timeStr);
        lines.push({
          id: `line-${idCounter++}`,
          time: timeInSeconds,
          text: text,
        });
      }
    }
  }
  
  // Sort lyric lines chronologically
  return lines.sort((a, b) => a.time - b.time);
}

/**
 * Compiles structured lines back to standard LRC document string
 */
export function compileLRC(lines: LRCLine[]): string {
  const sorted = [...lines].sort((a, b) => a.time - b.time);
  return sorted
    .map((line) => `[${formatLRCTime(line.time)}] ${line.text}`)
    .join("\r\n");
}
