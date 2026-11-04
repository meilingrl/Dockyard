const paths = {
  back: "m14 5-7 7 7 7",
  forward: "m10 5 7 7-7 7",
  up: "m5 14 7-7 7 7M12 7v13",
  refresh:
    "M20 7v5h-5M4 17v-5h5M5.5 8a7 7 0 0 1 11.8-3L20 8M4 16l2.7 3A7 7 0 0 0 18.5 16",
  plus: "M12 5v14M5 12h14",
  close: "m7 7 10 10M17 7 7 17",
  chevron: "m9 5 7 7-7 7",
  search: "M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  copy: "M8 7V3h12v13h-4M4 7h12v14H4z",
  paste: "M8 5H4v16h16V5h-4M8 3h8v4H8z",
  rename: "M8 4H4v16h4M16 4h4v16h-4M12 4v16M9 4h6M9 20h6",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  list: "M8 5h13M8 12h13M8 19h13M3 5h1M3 12h1M3 19h1",
  info: "M12 11v6M12 7h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
  computer: "M3 4h18v13H3zM8 21h8M12 17v4",
  server: "M4 3h16v18H4zM4 9h16M4 15h16M7 6h1M7 12h1M7 18h1",
  drive: "M4 7h16l2 11H2zM2 18v3h20v-3M16 18h3",
  folder: "M3 7V4h7l3 3h8v14H3z",
  activity: "M3 3v18h18M5 13h3l3-7 4 12 3-6h3",
  transfer: "M3 7h17l-4-4M21 17H4l4 4",
  backup: "M3 10a9 9 0 1 1 1 8M3 3v7h7M12 7v6l4 2",
  apps: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  settings: "M4 7h16M4 17h16M9 4v6M16 14v6",
  check: "m5 12 5 5L20 7",
  sort: "M4 5h16M4 12h11M4 19h6",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  pin: "m8 3 8 0-1 6 4 4H5l4-4zM12 13v8",
};
export function icon(name, cls = "") {
  return `<svg class="ui-icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name] || paths.folder}"/></svg>`;
}
export function fileIcon(row) {
  if (row.IsDir)
    return `<svg class="file-art" viewBox="0 0 48 42" aria-hidden="true"><path fill="#dba940" d="M3 7a4 4 0 0 1 4-4h12l5 5h17a4 4 0 0 1 4 4v22H3z"/><path fill="#f4cf6a" d="M3 15a4 4 0 0 1 4-4h34a4 4 0 0 1 4 4v19a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4z"/><path fill="#ffdc7d" d="M7 11h34a4 4 0 0 1 4 4v2H3v-2a4 4 0 0 1 4-4z"/></svg>`;
  const ext = row.Name.split(".").pop().toLowerCase();
  const color = /^(png|jpg|jpeg|webp|heic)$/.test(ext)
    ? "#a36ac4"
    : /^(mp4|mov|mkv)$/.test(ext)
      ? "#7a6ad1"
      : /^(zip|gz|tar|7z)$/.test(ext)
        ? "#ba9454"
        : ext === "pdf"
          ? "#d76362"
          : /^(js|py|ts|json|md)$/.test(ext)
            ? "#668a9b"
            : "#568cc9";
  const glyph = /^(png|jpg|jpeg|webp|heic)$/.test(ext)
    ? '<circle cx="18" cy="17" r="3"/><path d="m12 30 8-8 5 5 5-7 6 10z"/>'
    : /^(mp4|mov|mkv)$/.test(ext)
      ? '<path d="m20 16 12 8-12 8z"/>'
      : '<path d="M15 18h14M15 24h18M15 30h12" stroke="currentColor" stroke-width="2" fill="none"/>';
  return `<svg class="file-art" viewBox="0 0 48 42" style="color:${color}" aria-hidden="true"><path fill="#fcfcfd" stroke="#d1d6df" d="M10 2h19l10 10v26a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z"/><path fill="#e7ebf1" d="M29 2v10h10z"/><g fill="currentColor">${glyph}</g></svg>`;
}
