const documents = {
  registration: ['TT 68/2025/TT-BTC, sửa bởi TT 121/2026/TT-BTC', 'https://xaydungchinhsach.chinhphu.vn/toan-van-thong-tu-ban-hanh-bieu-mau-su-dung-trong-dang-ky-doanh-nghiep-dang-ky-ho-kinh-doanh-119260910084200046.htm'],
  company: ['Luật Doanh nghiệp 59/2020/QH14', 'https://vanban.chinhphu.vn/?classid=1&docid=200447&pageid=27160&typegroupid=3'],
  tax: ['NĐ 252/2026/NĐ-CP', 'https://vanban.chinhphu.vn/?docid=218690&orggroupid=2&pageid=27160'],
  filing: ['TT 89/2026/TT-BTC', 'https://vanban.chinhphu.vn/?classid=1&docid=218974&orggroupid=4&pageid=27160'],
  micro: ['TT 58/2026/TT-BTC', 'https://congbao.chinhphu.vn/van-ban/thong-tu-so-58-2026-tt-btc-469663.htm'],
  acc: ['Luật Kế toán 88/2015/QH13', 'https://vanban.chinhphu.vn/?docid=183198&lang=vi&pageid=27160'],
  sme: ['Luật 28/2026/QH16', 'https://xaydungchinhsach.chinhphu.vn/toan-van-luat-phat-trien-doanh-nghiep-nho-va-vua-so-28-2026-qh16-119261216162250569.htm'],
  incentive: ['NQ 198/2025/QH15', 'https://vanban.chinhphu.vn/?classid=1&docid=213695&pageid=27160'],
  invoice: ['TT 91/2026/TT-BTC', 'https://vanban.chinhphu.vn/?docid=219006&pageid=27160'],
  labor: ['NĐ 145/2020/NĐ-CP', 'https://vanban.chinhphu.vn/default.aspx?docid=201967&pageid=27160'],
  accident: ['NĐ 39/2016/NĐ-CP', 'https://vanban.chinhphu.vn/?docid=185028&pageid=27160'],
  safety: ['TT 07/2016/TT-BLĐTBXH', 'https://vanban.chinhphu.vn/default.aspx?docid=186084&pageid=27160'],
  health: ['TT 58/2026/TT-BYT', 'https://vanban.chinhphu.vn/?docid=220470&pageid=27160&typegroupid=6'],
  insurance: ['Luật BHXH 41/2024/QH15', 'https://vanban.chinhphu.vn/?classid=1&docid=211199&pageid=27160'],
  social: ['TT 12/2025/TT-BNV', 'https://xaydungchinhsach.chinhphu.vn/toan-van-thong-tu-12-2025-tt-bnv-quy-dinh-chi-tiet-mot-so-dieu-cua-luat-bhxh-ve-bhxh-bat-buoc-11925070415595016.htm'],
  contract: ['TT 10/2020/TT-BLĐTBXH', 'https://vbpl.vn/FileData/TW/Lists/vbpq/Attachments/146696/VanBanGoc_TT%2010%202020%20BL%C4%90TBXH.pdf#page=1'],
  commerce: ['Luật TMĐT 122/2025/QH15', 'https://vanban.chinhphu.vn/?docid=216503&pageid=27160'],
  online: ['NĐ 248/2026/NĐ-CP', 'https://vanban.chinhphu.vn/?docid=218747&pageid=27160&typegroupid=4'],
} as const;

export function cite(id: keyof typeof documents, article: string) {
  const [name, url] = documents[id];
  return { name, url, article };
}
