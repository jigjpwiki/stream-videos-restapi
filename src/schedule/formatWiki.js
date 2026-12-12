// Numeric references prevent Wiki syntax and line injection, including control characters.
export function escapeName(name) {
  return [...name].map(c => /[\p{L}\p{N} ]/u.test(c) ? c : `&#${c.codePointAt(0)};`).join('');
}
export function formatRows(rows, empty) {
  if (!rows.length) return `CENTER:${empty}`;
  return rows.map(row => {
    const time = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(row.date)).replace(':', '時') + '分～';
    const icon = {youtube:'youtube,#ff0033',twitch:'twitch,#9246ff',tiktok:'tiktok,#000000'}[row.platform];
    if(!icon)throw new Error('Unknown schedule platform');
    if (row.facePage && !/^[\p{L}\p{N} _・ー。]+\/face\.png$/u.test(row.facePage)) throw new Error('Unsafe face path');
    const waiting = row.waitingForStart ? '[開始待ち] ' : '';
    const face = row.facePage ? `&ref(${row.facePage},nolink,25x25); ` : '';
    const secondary = row.tiktokUrl && /^https:\/\/www\.tiktok\.com\/@[a-z0-9_.]{1,30}\/live$/.test(row.tiktokUrl) ? ` &fa(fa-brands fa-tiktok,#000000); [[TikTok>${row.tiktokUrl}]]` : '';
    return `-&fa(fa-brands fa-${icon}); ${time} ${waiting}${face}[[${escapeName(row.name)}>${row.url}]]${secondary}`;
  }).join('\n');
}
export const markers = ['// JIGWIKI_LIVE_BEGIN', '// JIGWIKI_LIVE_END', '// JIGWIKI_UPCOMING_BEGIN', '// JIGWIKI_UPCOMING_END'];
export function replaceSections(source, sections) {
  const positions = markers.map(marker => {
    if (source.split(marker).length !== 2) throw new Error('Missing or duplicate Wiki marker');
    const at = source.indexOf(marker);
    if (at > 0 && source[at - 1] !== '\n') throw new Error('Wiki marker must occupy its own line');
    if (!(source.startsWith('\n', at + marker.length) || source.startsWith('\r\n', at + marker.length))) throw new Error('Wiki marker must occupy its own line');
    return at;
  });
  if (!positions.every((p, i) => !i || p > positions[i - 1])) throw new Error('Incorrect Wiki marker order');
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  let result = source;
  for (const [i, content] of [[2, formatRows(sections.upcoming, 'このあと配信予定はありません')], [0, formatRows(sections.live, sections.tiktokUnavailable ? '現在、確認済みの配信はありません' : '現在、配信中の配信はありません') + (sections.tiktokUnavailable ? '\nCENTER:TikTok LIVEの情報は更新待ちです' : '')]]) {
    const start = positions[i] + markers[i].length + newline.length;
    result = result.slice(0, start) + content.replaceAll('\n', newline) + newline + result.slice(positions[i + 1]);
  }
  return result;
}
