"use strict";

/* ============================================================
 * 定数
 * ========================================================== */

const SCHEMA_VERSION = 1;
const STATE_SCRIPT_ID = "scenario-tool-editor-state";

/* ============================================================
 * ユーティリティ
 * ========================================================== */

function uid(prefix) {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return (prefix || "id") + "_" + crypto.randomUUID();
  }
  return (prefix || "id") + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 10);
}

function clampLevel(level) {
  return Math.min(6, Math.max(1, level));
}

/* ============================================================
 * 要素参照
 * ========================================================== */

const el = {
  modeSwitch: document.getElementById("mode-switch"),
  btnModeEdit: document.getElementById("btn-mode-edit"),
  btnModePreview: document.getElementById("btn-mode-preview"),
  sidebarOpenBtn: document.getElementById("btn-sidebar-open"),
  sidebarCloseBtn: document.getElementById("btn-sidebar-close"),
  sidebarBackdrop: document.getElementById("sidebar-backdrop"),
  sidebar: document.getElementById("sidebar"),
  sidebarTitle: document.getElementById("sidebar-title"),
  sidebarBody: document.getElementById("sidebar-body"),

  sectionLoad: document.getElementById("section-load"),
  fileInput: document.getElementById("file-input"),
  loadStatus: document.getElementById("load-status"),
  btnLoadCancel: document.getElementById("btn-load-cancel"),
  resumePanel: document.getElementById("resume-panel"),
  resumeList: document.getElementById("resume-list"),

  sectionEditor: document.getElementById("section-editor"),
  editorBody: document.getElementById("editor-body"),

  sectionPreview: document.getElementById("section-preview"),
  previewContent: document.getElementById("preview-content"),
  tocPanelInline: document.getElementById("toc-panel-inline"),
  tocListInline: document.getElementById("toc-list-inline"),
  npcCardsInline: document.getElementById("npc-cards-inline"),

  miniToolbar: document.getElementById("mini-toolbar"),
  btnUndo: document.getElementById("btn-undo"),
  btnFindToggle: document.getElementById("btn-find-toggle"),
  btnInsertEmptyLine: document.getElementById("btn-insert-empty-line"),
  btnSplitCopy: document.getElementById("btn-split-copy"),
  findBar: document.getElementById("find-bar"),
  findInput: document.getElementById("find-input"),
  btnFindRun: document.getElementById("btn-find-run"),
  btnFindPrev: document.getElementById("btn-find-prev"),
  btnFindNext: document.getElementById("btn-find-next"),
  btnFindClose: document.getElementById("btn-find-close"),
  replaceInput: document.getElementById("replace-input"),
  btnReplaceAll: document.getElementById("btn-replace-all"),
  findStatus: document.getElementById("find-status"),
  exportBar: document.getElementById("export-bar"),
  exportFormatSelect: document.getElementById("export-format-select"),
  btnExportDownload: document.getElementById("btn-export-download"),
  btnExportSaveAs: document.getElementById("btn-export-saveas"),
  btnExportShare: document.getElementById("btn-export-share"),
  exportTarget: document.getElementById("export-target"),

  linkPickerBackdrop: document.getElementById("link-picker-backdrop"),
  linkPicker: document.getElementById("link-picker"),
  linkPickerBody: document.getElementById("link-picker-body"),
  btnLinkPickerClose: document.getElementById("btn-link-picker-close"),

  toast: document.getElementById("toast"),
};

/* ============================================================
 * アプリ状態
 * ========================================================== */

const state = {
  mode: "edit", // "edit" | "preview"
  loaded: false,
  meta: {
    schemaVersion: SCHEMA_VERSION,
    savedAt: null,
    sourceFileName: null,
  },
  npcs: [], // NPCカード(5.10): [{id, name, profile, params, status, skills}]
};

/* ============================================================
 * 読み込み(5.1・5.15)
 * ========================================================== */

// 複数ファイルの同時読み込みに対応する(2026-07-27、Mikoto要望)。シナリオがシーンごとに
// 複数のTXTに分かれて書かれている場合があるため、選んだ順に上から連結して1本の本文にする。
// 読み込み済みの状態からさらに追加したい場合のために、置き換え(replace)と末尾追加(append)の
// 2モードを持たせている(サイドバー最下部のボタンから呼ぶ。5.1参照)。
let pendingLoadMode = "replace";

el.fileInput.addEventListener("change", () => {
  const files = Array.from(el.fileInput.files || []);
  const mode = pendingLoadMode;
  pendingLoadMode = "replace";
  // 同じファイルを続けて選び直せるよう、値をクリアしておく(changeイベントが発火しなくなるため)。
  el.fileInput.value = "";
  if (files.length === 0) return;
  loadFiles(files, mode);
});

async function loadFiles(files, mode) {
  el.loadStatus.textContent =
    files.length > 1 ? `${files.length}件のファイルを読み込んでいます…` : "ファイルを読み込んでいます…";
  const parts = [];
  for (const file of files) {
    try {
      parts.push(await readFileAsPart(file));
    } catch (e) {
      console.error(e);
      el.loadStatus.textContent = `「${file.name}」の読み込みに失敗しました: ${e.message}`;
      return;
    }
  }
  applyLoadedParts(parts, mode);
}

// 1ファイルを読み込み、本文HTML・NPC・表示用のラベルに変換する(実際の反映はapplyLoadedParts)。
async function readFileAsPart(file) {
  const isPdf = /\.pdf$/i.test(file.name) || file.type === "application/pdf";
  if (isPdf) {
    const text = await extractPdfText(file);
    return { fileName: file.name, kind: "PDF", html: plainTextToStructureHtml(text), npcs: [] };
  }

  const buffer = await file.arrayBuffer();
  const text = decodeTextFile(buffer);
  const isHtml = /\.html?$/i.test(file.name) || /<html[\s>]/i.test(text.slice(0, 500));
  if (isHtml) {
    const data = parseToolExportedHtml(text);
    return {
      fileName: file.name,
      kind: "本ツールで書き出したHTML",
      html: data.bodyHtml || "",
      npcs: Array.isArray(data.npcs) ? data.npcs : [],
      meta: data,
    };
  }
  return { fileName: file.name, kind: "TXT", html: plainTextToStructureHtml(text), npcs: [] };
}

function applyLoadedParts(parts, mode) {
  const html = parts.map((p) => p.html).join("\n");
  const npcs = parts.reduce((acc, p) => acc.concat(p.npcs), []);
  const names = parts.map((p) => p.fileName).join(" / ");

  if (mode === "append") {
    // 追加読み込みは「元に戻す」で取り消せるようにする(2026-07-27)。
    pushUndoSnapshot();
    el.editorBody.innerHTML = el.editorBody.innerHTML + "\n" + html;
    normalizeEditorStructure();
    state.npcs = state.npcs.concat(npcs);
    state.meta.sourceFileName = state.meta.sourceFileName
      ? `${state.meta.sourceFileName} / ${names}`
      : names;
    el.loadStatus.textContent = `読み込み済み: ${state.meta.sourceFileName}`;
    clearSearchHighlights();
    syncAllHeadingIndents();
    scheduleAutoRender();
    renderSidebarBody();
    showToast(`${parts.length}件のファイルを末尾に追加しました。`);
    return;
  }

  el.editorBody.innerHTML = html;
  normalizeEditorStructure();
  // 本ツールで書き出したHTMLが含まれる場合は、その保存情報を引き継ぐ(複数ある場合は最初のもの)。
  const exported = parts.find((p) => p.meta);
  state.meta = {
    schemaVersion: (exported && exported.meta.schemaVersion) || SCHEMA_VERSION,
    savedAt: (exported && exported.meta.savedAt) || null,
    sourceFileName: names,
  };
  state.npcs = npcs;
  const kindLabel = parts.length > 1 ? `${parts.length}ファイルを連結` : parts[0].kind;
  finishLoad(names, kindLabel);
  adoptStoredHandleForNames(parts.map((p) => p.fileName));
}

// 本文の直下を「ブロック要素だけ」の状態に整える(2026-08-01)。
//
// 段落を"\n"でつないだHTMLをinnerHTMLに流し込むと、<p>と<p>の間に改行だけのテキスト
// ノードが残る。見た目には影響しないが、これは段落のどこにも属さない編集可能な位置
// であり、タップ位置の解決を不安定にする要因になる。iPhoneで編集した内容を復元した
// ときにカーソルが意図しない場所へ飛ぶ、という報告(2026-08-01、Mikoto)を受けて、
// 読み込み・復元の直後に必ず通すようにした。
// あわせて、段落に包まれていない裸のテキスト・インライン要素も<p>で包み直す。
// iOS(WebKit)は編集中に、見た目を保つための<span style="font-size:...">を本文へ
// 勝手に差し込む(2026-08-01、Mikotoの実機書き出しHTMLで確認。4回往復したファイルに
// 21個混入しており、そのうち1つは中身が空だった)。
//
// 空の<span>は「目に見えないのにカーソルを置ける位置」を作るため、タップ位置の解決を
// 狂わせる直接の原因になる。中身のあるものも、テキストを余計な入れ子に分断して
// カーソルの当たり判定を不安定にする。ツール自身はクラスの無い<span>を作らない
// (コピー範囲・見出し・検索マークはすべてクラスを持つ)ので、クラスの無い<span>は
// 編集の痕跡と判断して外してよい。
function hasEditingArtifacts(root) {
  return Array.from(root.querySelectorAll("span")).some((s) => !String(s.className).trim());
}

function stripEditingArtifacts(root) {
  Array.from(root.querySelectorAll("span"))
    .filter((s) => !String(s.className).trim())
    .forEach((span) => {
      const parent = span.parentNode;
      if (!parent) return;
      while (span.firstChild) parent.insertBefore(span.firstChild, span);
      span.remove();
    });
  root.normalize();
}

// 編集中の本文から、iOSなどが差し込んだ編集の痕跡(クラスの無い<span>)を取り除く
// (2026-11-20、Mikoto報告: 文末をタップしたのに次の文頭にカーソルが飛ぶ、指を動かしても
// カーソルがなかなか動かない。コピー範囲の近く以外でも起きていた)。
//
// 痕跡はこれまで読み込み・復元・書き出しのときにしか取り除いていなかった。そのため、
// 行をつなぐバックスペースなど、ブラウザ標準の削除に任せている操作のたびに編集中の本文に
// 溜まり続け、上の説明のとおりタップ位置の解決を狂わせていたと判断した(推測。iPhone実機では
// 未確認)。タップの最中に本文を書き換えると、それ自体がカーソルのずれの原因になる
// (2026-08-01の不具合)ため、取り除くのは入力の直後だけにし、カーソルの位置は保つ。
// 文字ノードの結合(normalize)はカーソルの位置が変わるため、ここでは行わない。
function stripEditingArtifactsKeepingCaret() {
  const spans = Array.from(el.editorBody.querySelectorAll("span")).filter((s) => !String(s.className).trim());
  if (spans.length === 0) return false;
  const sel = window.getSelection();
  const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
  let node = range && range.collapsed ? range.startContainer : null;
  let offset = range ? range.startOffset : 0;

  spans.forEach((span) => {
    const parent = span.parentNode;
    if (!parent) return;
    const idx = Array.prototype.indexOf.call(parent.childNodes, span);
    // カーソルの位置を、外した<span>の親を基準にした位置へ置き換える
    if (node === span) {
      node = parent;
      offset = idx + offset;
    } else if (node === parent && offset > idx) {
      offset += span.childNodes.length - 1;
    }
    while (span.firstChild) parent.insertBefore(span.firstChild, span);
    span.remove();
  });

  if (node && node.isConnected && el.editorBody.contains(node)) {
    const max = node.nodeType === 3 ? node.data.length : node.childNodes.length;
    const caret = document.createRange();
    caret.setStart(node, Math.min(offset, max));
    caret.collapse(true);
    sel.removeAllRanges();
    sel.addRange(caret);
  }
  return true;
}

function normalizeEditorStructure() {
  const body = el.editorBody;
  stripEditingArtifacts(body);
  let pending = [];
  const flushPending = () => {
    if (pending.length === 0) return;
    const p = document.createElement("p");
    pending[0].parentNode.insertBefore(p, pending[0]);
    pending.forEach((n) => p.appendChild(n));
    pending = [];
  };

  Array.from(body.childNodes).forEach((node) => {
    if (node.nodeType === 3) {
      // 空白だけのテキストノードは捨てる(段落の外にある意味のない編集位置)
      if (!node.data.trim()) { node.remove(); return; }
      pending.push(node);
      return;
    }
    if (node.nodeType !== 1) { node.remove(); return; }
    if (node.tagName === "P" || node.tagName === "DIV") { flushPending(); return; }
    pending.push(node);
  });
  flushPending();

  // 中身が空のコピー範囲は高さが潰れ、見えないのにカーソルを置ける位置になる。
  // <br>で1行分を確保して、通常の空行と同じ扱いにする(2026-08-01、実機HTMLで4件確認)。
  body.querySelectorAll(".cp-target").forEach(ensureCopyTargetHeight);

  // 文章のある段落の末尾に1つだけ残った<br>を取り除く(2026-11-20、Mikotoの書き出しHTMLで
  // 2件確認)。見た目には何も無いが、その位置にカーソルを置けるため、文末をタップすると
  // 改行の後ろ(見た目では次の行の先頭)にカーソルが出ることがある(推測)。<br>が2つ続く
  // 場合は、最後の空行として表示されている(Enterで作った改行)ので残す。
  Array.from(body.children).forEach((p) => {
    const last = p.lastChild;
    if (!last || last.nodeName !== "BR") return;
    const prev = last.previousSibling;
    if (!prev || prev.nodeName === "BR") return;
    if ((p.textContent || "").trim() === "") return;
    last.remove();
  });

  // 見出しと同じ段落に別の内容が入り込んでいたら切り離す(以前の版で作られた文書への対処)
  isolateAllHeadings();

  // コピー範囲の後ろに同じ段落の文章が続いていたら切り離し、ボタンの行に紛れ込んだ
  // 文章を戻す(以前の版で作られた文書への対処。repairCopyRanges参照)
  repairCopyRanges();

  // 分割されたテキストノードを結合し、余計な境界をなくす
  body.normalize();
}

// 見出しは常に段落1つを占める(5.4)。見出しと同じ段落に別の内容(文章・コピー範囲など)が
// 入り込んでいたら、見出しの前後で段落を切り離す(2026-09-28、Mikoto報告: 見出しの直後に
// コピー範囲がある場面で見出しの末尾でEnterを押すと、コピー範囲の1段落目の後ろに新しい
// 段落ができていた。コピー範囲の先頭でのバックスペースなどで、コピー範囲が見出しと同じ
// 段落に入っていたのが原因。コピー範囲は見た目がブロックのため、画面では同じ段落かどうか
// 判断できず、手で直す手段も無かった)。切り離したかどうかを返す。
function isolateHeading(mark) {
  const block = closestBlock(mark);
  if (!block || block === el.editorBody || mark.parentNode !== block) return false;
  const tag = block.tagName === "DIV" ? "div" : "p";
  const meaningful = (n) => !(n.nodeType === 3 && n.data.trim() === "") && n.nodeName !== "BR";
  const before = [];
  const after = [];
  for (let n = block.firstChild; n && n !== mark; n = n.nextSibling) before.push(n);
  for (let n = mark.nextSibling; n; n = n.nextSibling) after.push(n);
  const moveOut = (nodes, where) => {
    const p = document.createElement(tag);
    p.style.marginLeft = block.style.marginLeft;
    nodes.forEach((n) => p.appendChild(n));
    if (where === "before") {
      trimTrailingLineBreaks(p);
      block.parentNode.insertBefore(p, block);
    } else {
      trimLeadingLineBreaks(p);
      block.parentNode.insertBefore(p, block.nextSibling);
    }
    return p;
  };

  const moved = [];
  if (before.some(meaningful)) moved.push(moveOut(before, "before"));
  if (after.some(meaningful)) moved.push(moveOut(after, "after"));
  if (moved.length === 0) return false;
  // 見出しの段落の外に出た、改行や空白だけの残りを落とす
  Array.from(block.childNodes).forEach((n) => { if (n !== mark && !meaningful(n)) n.remove(); });
  // コピー範囲の継ぎ目用に0にしていた下マージンは、コピー範囲と一緒に新しい段落へ移る
  block.style.marginBottom = "";
  moved.forEach((p) => {
    p.querySelectorAll(".cp-wrap").forEach((w) => { if (w.dataset.cpid) syncCopyWrapChain(w.dataset.cpid); });
  });
  return true;
}

function isolateAllHeadings() {
  let changed = false;
  el.editorBody.querySelectorAll(".h-mark").forEach((m) => { if (isolateHeading(m)) changed = true; });
  return changed;
}

/* ============================================================
 * 改行と段落の共通ルール(5.20、2026-08-13、Mikoto要望)
 *
 * 「空行 = 段落の区切り」「改行1つ = 詰まった改行」を、読み込み・キー入力・コピー・
 * 貼り付け・書き出しのすべてで共通の規則にする。段落(<p>)の境界には余白(0.9em)が
 * 入り、詰まった改行(<br>)には入らないため、この2つを使い分けられるとプレビューの
 * 視認性が上がる、というのが出発点。
 *
 * 変換はこの2つの関数に集約し、どの経路でも同じ解釈になるようにしている。
 * ========================================================== */

// 本文の構造 → プレーンテキスト。段落は空行、詰まった改行は改行1つで表す。
function structureToPlainText(root) {
  const holder = root.cloneNode(true);
  // コピペボタンのラベル(「📋コピー」)は本文ではないので持ち出さない。
  holder.querySelectorAll(".cp-btn").forEach((btn) => btn.remove());
  holder.querySelectorAll("br").forEach((br) => br.replaceWith(document.createTextNode("\n")));

  const blocks = Array.from(holder.children).filter((n) => n.tagName === "P" || n.tagName === "DIV");
  // 段落をまたがない範囲(1つの段落の内側だけ)は、そのまま文字列にする。
  // 行末の<br>はブラウザが高さ確保のために置くものなので、末尾の改行は落とす。
  if (blocks.length === 0) return (holder.textContent || "").replace(/\n$/, "");
  return blocks.map((b) => (b.textContent || "").replace(/\n$/, "")).join("\n\n");
}

// プレーンテキスト → 本文の構造。段落の区切りの判定だけは、空行が2つ3つと続く実データ
// にも耐えるよう「1つ以上の空行」を区切りとして扱う(書き出し側は常に空行1つ)。
function plainTextToStructureHtml(text) {
  // ファイル末尾の改行がそのまま余計な<br>になり、最終行がいきなり「空行の上」の
  // 扱いになってしまうため、前後の改行は落としてから分割する。
  // 1文字下げの行も段落の始まりとして扱う(indentedLinesToParagraphs参照)
  const normalized = indentedLinesToParagraphs(text).replace(/^\n+|\n+$/g, "");
  return normalized
    .split(/\n{2,}/)
    .map((block) => {
      // 空行だけで高さを保ちたい段落は<br>で1行分を確保する。&nbsp;だと選択・コピー・
      // NPC自動抽出時に余分な空白文字として残ってしまうため(2026-07-24、Mikoto報告)。
      if (block === "") return "<p><br></p>";
      return "<p>" + block.split("\n").map(escapeHtml).join("<br>") + "</p>";
    })
    .join("\n");
}

// 読み込んだTXT・PDFの「1文字下げで始まる行」を段落の始まりとして扱う(2026-11-25、
// Mikoto要望)。シナリオのTXTは段落を空行ではなく行頭の字下げ(全角スペース)で表す
// ものが多く、「改行1つ=詰まった改行」の規則(5.20)のままでは段落として認識されなかった。
// Mikoto選択により、字下げの空白は取り除き(段落の余白が代わりになる)、字下げの行が
// 続く場合も1行ずつ段落にする。空白だけの行も空行として扱う。
// 5.20の「全経路で共通の規則」に従い、読み込みだけでなく貼り付けにも適用する
// (plainTextToStructureHtmlの中で通す。Mikoto指示により例外にしない)。そのため、ツール内で
// コピーした本文に行頭の空白で始まる行があると、貼り直したときにその行は段落になる。
function indentedLinesToParagraphs(text) {
  const lines = String(text).replace(/\r\n|\r/g, "\n").split("\n");
  const out = [];
  lines.forEach((line) => {
    if (/^[ \t　]*$/.test(line)) { out.push(""); return; }
    const indent = line.match(/^[ \t　]+/);
    if (!indent) { out.push(line); return; }
    if (out.length > 0 && out[out.length - 1] !== "") out.push("");
    out.push(line.slice(indent[0].length));
  });
  return out.join("\n");
}

// UTF-8として厳密デコードを試み、失敗したらShift-JIS(CP932)として読み直す。
// Windowsで作成されたシナリオTXTにはShift-JIS保存のものが少なくなく、これをUTF-8前提で
// 読むと文字化けする(2026-07-24、Mikoto報告で判明)。本ツールが書き出すHTMLは常にUTF-8
// (`<meta charset="UTF-8">`)のため、こちらの判定には影響しない。
function decodeTextFile(arrayBuffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(arrayBuffer);
  } catch (e) {
    return new TextDecoder("shift_jis").decode(arrayBuffer);
  }
}


/* ============================================================
 * PDF読み込み(5.1・4章)
 * pdf.js(vendor/pdfjs/)を用いてテキストを抽出する。
 *
 * 2026-09-28、全面的に作り直した(Mikoto要望。「エンジェル・デビル・インプロパー」
 * 「手繰り喚せろよイクテュエス」の2本で、付属のTXT版と突き合わせて検証)。旧実装で
 * 起きていた問題と、それぞれの対処は次のとおり。
 *
 *  1. ページ端の目次(インデックス)が本文の同じ高さの行に混ざる
 *     → 行を「横に大きく離れた塊(セグメント)」単位に分け、全ページの同じ位置に
 *       同じ文字列で繰り返し現れる塊は、目次・柱・フッターとみなして除外する。
 *  2. 段組み・メモ欄を認識できず、左右の文章が1行ずつ交互に混ざる
 *     → ページ中央付近に限らず「文字の無い縦の帯(溝)」を探して段を分け、
 *       段をまたぐ見出しなどで区切られたブロックごとに左の段→右の段の順に読む。
 *  3. 改ページ・手動改行で文の途中に改行が入る
 *     → ページをまたいでも1つの流れとして扱い、行末が文の途中(句点などで
 *       終わっていない)なら次の行とつなぐ。
 *  4. 改ページ前後の文章が抜ける
 *     → 旧実装はページ上下5%の帯と、本文より小さい文字(ルビ扱い)を一律に捨てて
 *       いた。本文が余白近くまで組まれたページや、小さい文字の注記がそのまま
 *       消えていたため、どちらも条件を絞った(ページ番号だけの行/本文の真上に
 *       乗っている小さい文字だけを除く)。
 *  5. 文字の間に余計なスペースが入る(字間を空けた見出し、和欧間のスペース)
 *     → 日本語の文字に隣接する半角スペースを取り除く(英単語間のスペースは残す)。
 *  6. 「⾒」「⻑」のような、見た目は同じだが別の文字(康熙部首・CJK部首補助)が
 *     混ざり、検索・一括置換で引っかからない
 *     → 通常の漢字に置き換える。
 * ========================================================== */

// pdf.js は index.html から type="module" で読み込んでおり(6.5.438 legacyビルド、2026-11-20更新)、
// 読み込み後は globalThis.pdfjsLib が使える。モジュールはこのapp.jsより後に実行されるため、
// workerSrcの設定はPDFを開く時点で行う。
// 旧版(3.11.174)はCVE-2024-4367の対象で、回避策としてisEvalSupported:falseを指定していたが、
// 6.5.438は修正済みでこのオプション自体が廃止されたため指定しない。CVE-2026-16633(5.6.83〜6.2.108)
// も修正済みの版である。
const PDFJS_WORKER_SRC = "vendor/pdfjs/pdf.worker.min.mjs?v=6.5.438";

async function extractPdfText(file) {
  el.loadStatus.textContent = `PDF「${file.name}」を解析しています…`;
  if (!window.pdfjsLib) throw new Error("pdf.jsの読み込みに失敗しています。");
  const pdfjsLib = window.pdfjsLib;
  pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_SRC;
  const arrayBuffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({
    data: arrayBuffer,
  }).promise;

  // 繰り返し要素(目次・柱)の判定に全ページを見比べる必要があるため、
  // まず全ページを「塊(セグメント)」まで分解してから、まとめて並べ直す。
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const textContent = await page.getTextContent();
    const viewport = page.getViewport({ scale: 1 });
    pages.push(buildPdfPageSegments(textContent, viewport.width, viewport.height));
  }
  removeRepeatedPdfSegments(pages);

  const lines = [];
  pages.forEach((page) => {
    removePdfPageNumbers(page);
    orderPdfPageLines(page).forEach((line) => lines.push(line));
  });
  return joinPdfLines(lines);
}

/* ---------- 文字の正規化 ---------- */

// CJK部首補助(U+2E80〜)のうち、日本語フォントの抽出で通常の漢字の代わりに
// 現れることがあるもの。康熙部首(U+2F00〜)はNFKC正規化で通常の漢字に戻るが、
// こちらは戻らないため個別に対応させる。
const PDF_RADICAL_MAP = {
  "⺟": "母", "⺠": "民", "⻁": "虎", "⻄": "西", "⻆": "角",
  "⻑": "長", "⻘": "青", "⻝": "食", "⻣": "骨", "⻤": "鬼",
  "⻨": "麦", "⻩": "黄", "⻫": "斉", "⻭": "歯", "⻯": "竜",
  "⻲": "亀",
};

function normalizePdfChars(str) {
  return str
    .replace(/[⼀-⿕]/g, (c) => c.normalize("NFKC"))
    .replace(/[⺀-⻳]/g, (c) => PDF_RADICAL_MAP[c] || c)
    // 「‧」(U+2027)は中黒「・」の代わりに使われていることが多い(イクテュエスで確認)
    .replace(/‧/g, "・");
}

// 日本語の文字(かな・漢字・全角記号)
const PDF_CJK_CLASS = "\\u3000-\\u303F\\u3040-\\u30FF\\u31F0-\\u31FF\\u3400-\\u9FFF\\uF900-\\uFAFF\\uFF00-\\uFFEF・";
const PDF_CJK_RE = new RegExp(`[${PDF_CJK_CLASS}]`);
// 日本語と英数字の間の半角スペース(和欧間の空きがスペース文字として埋め込まれたもの。
// 「RP による」「6 版対応」)
const PDF_SPACE_CJK_LATIN_RE = new RegExp(
  `(?<=[${PDF_CJK_CLASS}]) +(?=[^\\s${PDF_CJK_CLASS}])|(?<=[^\\s${PDF_CJK_CLASS}]) +(?=[${PDF_CJK_CLASS}])`,
  "g"
);
// 1文字ずつ半角スペースで区切った字間(「注 意 事 項」「概 要」)。
// 「天竺 一」「てんじく はじめ」のような語と語の間のスペースは原文どおり残すため、
// スペースの両側がどちらも「1文字だけの語」の場合に限る(句読点は語の区切りとみなす)。
const PDF_WORD_CHAR_CLASS = "\\u3040-\\u30FA\\u30FC-\\u30FF\\u31F0-\\u31FF\\u3400-\\u9FFF\\uF900-\\uFAFF";
const PDF_LETTER_SPACING_RE = new RegExp(
  `(?<=(?:^|[^${PDF_WORD_CHAR_CLASS}])[${PDF_WORD_CHAR_CLASS}]) +(?=[${PDF_WORD_CHAR_CLASS}](?:$|[^${PDF_WORD_CHAR_CLASS}]))`,
  "g"
);

// 句読点・かっこ(、。「」など)や見出し記号(■▼★※など)の前後の半角スペース。
// 語の区切りとしての意味はない。
const PDF_PUNCT_CLASS = "\\u3001-\\u303F\\uFF01-\\uFF0F\\uFF1A-\\uFF20\\uFF3B-\\uFF40\\uFF5B-\\uFF65・\\u25A0-\\u25FF\\u2605\\u2606\\u203B";
const PDF_SPACE_NEAR_PUNCT_RE = new RegExp(`(?<=[${PDF_PUNCT_CLASS}]) +| +(?=[${PDF_PUNCT_CLASS}])`, "g");

const PDF_LINE_END_SPACE_RE = new RegExp(`(?<=[${PDF_WORD_CHAR_CLASS}]) +(?=[${PDF_WORD_CHAR_CLASS}]{1,4}$)`);

// TRPG用語の略称(KPC・PCなど)の文字間のスペース(「K P C」「KP C」「H O」)。
// Mikoto指定の8語に限る(2026-09-28)。長い語から順に当てる。
const PDF_ROLE_TERMS = ["KPC", "NPC", "KP", "PL", "PC", "RP", "HO", "GM"];
const PDF_ROLE_TERM_RES = PDF_ROLE_TERMS.map(
  (term) => new RegExp(`(?<![A-Za-z])${term.split("").join(" *")}(?![A-Za-z])`, "g")
);

function collapsePdfRoleTerms(text) {
  let result = text;
  PDF_ROLE_TERM_RES.forEach((re, i) => {
    result = result.replace(re, PDF_ROLE_TERMS[i]);
  });
  return result;
}

function tidyPdfSpacing(text) {
  return collapsePdfRoleTerms(text)
    .replace(PDF_SPACE_NEAR_PUNCT_RE, "")
    .replace(PDF_SPACE_CJK_LATIN_RE, "")
    .replace(PDF_LETTER_SPACING_RE, "")
    .replace(/ {2,}/g, " ")
    .trim();
}

/* ---------- 1ページ分: 断片 → 塊(セグメント) ---------- */

// ページ内のテキスト断片を、同じ高さ(ベースライン)ごとにまとめ、さらに横に大きく
// 離れた箇所で「塊」に分ける。ページ端の目次やメモ欄は、本文と同じ高さにあっても
// 別の塊になるため、後段で本文と混ざらずに扱える。
function buildPdfPageSegments(textContent, pageWidth, pageHeight) {
  const page = { width: pageWidth, height: pageHeight, segments: [], bodySize: 10 };
  let items = textContent.items
    .filter((it) => typeof it.str === "string" && it.str.trim() !== "")
    .map((it) => {
      const w = Math.max(it.width || 0, 0);
      const str = normalizePdfChars(it.str);
      return {
        x: it.transform[4],
        y: it.transform[5],
        w,
        size: pdfItemSize(Math.abs(it.transform[3]) || Math.abs(it.transform[0]) || 1, w, str),
        str,
      };
    });
  if (items.length === 0) return page;

  // 同じ位置に同じ文字列が重なっている断片(袋文字・影付き文字などの装飾)は1つにする。
  // 1pt未満ずらして重ねてあるもの(エンデビの目次で確認)もあるため、位置は許容差で比べる。
  const kept = new Map();
  items = items.filter((it) => {
    const tol = Math.max(1, it.size * 0.3);
    const same = kept.get(it.str) || [];
    if (same.some((k) => Math.abs(k.x - it.x) <= tol && Math.abs(k.y - it.y) <= tol)) return false;
    same.push(it);
    kept.set(it.str, same);
    return true;
  });

  removeAlignedPdfSpaces(items);

  // 本文の基準フォントサイズを、文字数で重み付けした最頻値として推定する
  const sizeWeights = new Map();
  items.forEach((it) => {
    const key = Math.round(it.size * 10) / 10;
    sizeWeights.set(key, (sizeWeights.get(key) || 0) + it.str.length);
  });
  let bodySize = items[0].size;
  let bestWeight = -1;
  sizeWeights.forEach((weight, key) => {
    if (weight > bestWeight) { bestWeight = weight; bodySize = key; }
  });
  page.bodySize = bodySize;

  items = items.filter((it) => !isPdfRuby(it, items));

  // 同じ高さの断片を行にまとめる(許容差は文字サイズに比例させる)
  items.sort((a, b) => b.y - a.y || a.x - b.x);
  const rows = [];
  items.forEach((it) => {
    const row = rows.find((r) => Math.abs(r.y - it.y) <= Math.max(r.size, it.size) * 0.5);
    if (row) {
      row.items.push(it);
      row.size = Math.max(row.size, it.size);
    } else {
      rows.push({ y: it.y, size: it.size, items: [it] });
    }
  });

  rows.forEach((row) => {
    row.items.sort((a, b) => a.x - b.x);
    let seg = null;
    row.items.forEach((it) => {
      const gap = seg ? it.x - seg.x1 : Infinity;
      // 字間を空けた見出し(「概　要」)は1つの塊のまま、隣の段の文字とは分かれるよう、
      // 小さい方の文字サイズを基準に判定する
      if (seg && gap <= Math.min(seg.size, it.size) * 1.5) {
        seg.parts.push(it);
        seg.x1 = Math.max(seg.x1, it.x + it.w);
        seg.size = Math.max(seg.size, it.size);
      } else {
        // 塊の高さは、同じ行にまとめた他の塊ではなく、塊自身の先頭の断片で決める
        // (ページ間で同じ位置かを比べる際に、隣の本文の行の高さに引きずられないように)
        seg = { y: it.y, x0: it.x, x1: it.x + it.w, size: it.size, parts: [it] };
        page.segments.push(seg);
      }
    });
  });
  page.segments.forEach((seg) => {
    seg.text = tidyPdfSpacing(joinPdfParts(seg.parts));
  });
  page.segments = page.segments.filter((seg) => seg.text !== "");
  return page;
}

// 断片の文字サイズ。pdf.js 4以降(2026-11-20に3.11.174→6.5.438へ更新)は、同じ行の中で
// 文字サイズが変わる部分(本文中の小さい括弧書きなど)も1つの断片にまとめ、先頭の文字の
// サイズだけを返すようになった。そのため「（ウクソル・コー/ポレーション）に属しています…」の
// ように小さい文字で始まる行が丸ごと小さい文字の行と判定され、前の行とつながらなくなった
// (エンデビで確認)。断片の幅を文字数で割った平均の文字幅のほうが少し大きい場合は、そちらを
// 実際の文字サイズとみなす。字間を大きく空けた見出しまで拡大しないよう、1.4倍までに限る。
// 英数字・半角カナは字によって幅が違い平均がサイズの目安にならない(混ぜて試したところ
// 他の9本で改行位置が大きく崩れた)ため、全角文字だけでできた断片に限って推定する。
function pdfItemSize(transformSize, width, str) {
  const chars = Array.from(str);
  if (chars.length < 6 || width <= 0) return transformSize;
  if (chars.some((c) => /[\x00-\x7E｡-ﾟ]/.test(c))) return transformSize;
  const est = width / chars.length;
  if (est > transformSize * 1.08 && est <= transformSize * 1.4) return est;
  return transformSize;
}

// 同じページの複数の行で、ほぼ同じ横位置に入っている「日本語と日本語の間の半角スペース」を
// 取り除く。お迎えには傘が必要では、ほぼ全行の同じ位置(行末の2〜3文字手前)に
// 「配慮す る。」「シ ノーソ」のようなスペースが入っていた(2026-09-28、Mikotoの実機確認)。
// 「天竺 一」「望月 紳助」のような語の区切りのスペースは、複数行で縦にそろうことはまず
// ないので残る。スペースの位置は、断片の幅を文字数で割って概算する。
function removeAlignedPdfSpaces(items) {
  const re = new RegExp(`(?<=[${PDF_WORD_CHAR_CLASS}]) (?=[${PDF_WORD_CHAR_CLASS}])`, "g");
  const spaces = [];
  items.forEach((it) => {
    const chars = Array.from(it.str);
    if (chars.length < 2) return;
    // 1文字ずつ空けた字間(「天 使 と 悪 魔」)は、後段の字間の処理にまとめて任せる。
    // ここで一部だけ消すと「天使 と悪魔」のように中途半端に残ってしまう。
    if (chars.filter((c) => c === " ").length / chars.length > 0.2) return;
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(it.str))) {
      const before = Array.from(it.str.slice(0, m.index));
      // 日本語は等幅として「前にある文字数×文字サイズ」で位置を見積もる
      // (半角スペース・英数字は半分の幅として数える)
      const units = before.reduce((a, c) => a + (/[\x20-\x7E]/.test(c) ? 0.5 : 1), 0);
      spaces.push({ it, index: before.length, x: it.x + units * it.size });
    }
  });
  if (spaces.length < 3) return;
  const aligned = spaces.filter((s) => {
    const tol = s.it.size * 0.8;
    const rows = new Set(spaces.filter((o) => Math.abs(o.x - s.x) <= tol).map((o) => Math.round(o.it.y)));
    return rows.size >= 3;
  });
  // 後ろの位置から消していけば、同じ断片内の他のスペースの位置がずれない
  aligned
    .sort((a, b) => b.index - a.index)
    .forEach((s) => {
      const chars = Array.from(s.it.str);
      if (chars[s.index] === " ") {
        chars.splice(s.index, 1);
        s.it.str = chars.join("");
      }
    });
}

// ルビ(ふりがな)の判定。旧実装は「本文より明確に小さい文字」をすべてルビとして
// 捨てていたため、小さい文字で組まれた注記まで消えていた。本文の文字の真上に
// 重なるように乗っている小さい文字だけをルビとみなす。
// 行の中に小さい文字で挟まれた注記(「ゾンビ（悪魔）となった」の「（悪魔）」、
// エンデビで確認)はベースラインがほぼ同じ高さなので、本文の文字の上端付近まで
// 持ち上がっているものに限る。
function isPdfRuby(it, items) {
  return items.some((base) => {
    if (base === it || base.size < it.size * 1.4) return false;
    const rise = it.y - base.y;
    if (rise < base.size * 0.6 || rise > base.size * 1.3) return false;
    const overlap = Math.min(it.x + it.w, base.x + base.w) - Math.max(it.x, base.x);
    return overlap > Math.min(it.w, base.w) * 0.3;
  });
}

// 同じ塊の断片をつなぐ。英数字どうしが離れて置かれている場合だけ半角スペースを挟む
// (日本語は断片の間にスペースを入れない)。
function joinPdfParts(parts) {
  let text = "";
  let prev = null;
  parts.forEach((p) => {
    if (prev) {
      const gap = p.x - (prev.x + prev.w);
      const a = text.slice(-1);
      const b = p.str.charAt(0);
      if (gap > Math.max(prev.size, p.size) * 0.15 && !PDF_CJK_RE.test(a) && !PDF_CJK_RE.test(b)) {
        text += " ";
      }
    }
    text += p.str;
    prev = p;
  });
  return text;
}

/* ---------- 全ページ横断: 目次・柱・ページ番号の除去 ---------- */

// 全ページのうち一定割合以上で、同じ位置に同じ文字列で現れる塊を除外する。
// ページ端の目次(インデックス)・柱・フッターなど、本文ではない繰り返し要素。
function removeRepeatedPdfSegments(pages) {
  if (pages.length < 4) return;
  // 同じ文字列の塊を集め、位置の差が小さい(±3pt)ものが何ページに現れるかを数える
  const byText = new Map();
  pages.forEach((page, pageIndex) => {
    page.segments.forEach((seg) => {
      if (!byText.has(seg.text)) byText.set(seg.text, []);
      byText.get(seg.text).push({ seg, pageIndex });
    });
  });
  const threshold = Math.max(3, Math.ceil(pages.length * 0.3));
  const repeated = new Set();
  byText.forEach((entries) => {
    if (entries.length < threshold) return;
    entries.forEach((a) => {
      const pagesSeen = new Set();
      entries.forEach((b) => {
        if (Math.abs(a.seg.x0 - b.seg.x0) <= 3 && Math.abs(a.seg.y - b.seg.y) <= 3) pagesSeen.add(b.pageIndex);
      });
      if (pagesSeen.size >= threshold) repeated.add(a.seg);
    });
    // 一部のページだけ数pt横にずれて描かれている場合がある(エンデビ77・78ページで確認)。
    // 繰り返し要素と確定したものと同じ文字列で、近い位置(±10pt)にあるものも除外する。
    const anchors = entries.filter((e) => repeated.has(e.seg));
    if (anchors.length === 0) return;
    entries.forEach((e) => {
      if (anchors.some((a) => Math.abs(a.seg.x0 - e.seg.x0) <= 10 && Math.abs(a.seg.y - e.seg.y) <= 10)) {
        repeated.add(e.seg);
      }
    });
  });
  pages.forEach((page) => {
    page.segments = page.segments.filter((seg) => !repeated.has(seg));
  });
}

// ページの上下12%以内にある、数字だけ(「- 12 -」「12 / 80」なども含む)の塊を
// ページ番号とみなして除外する。旧実装のように余白の帯ごと捨てると、余白近くまで
// 組まれた本文が改ページのたびに欠けるため、ページ番号の形をしたものに限る。
function removePdfPageNumbers(page) {
  const band = page.height * 0.12;
  page.segments = page.segments.filter((seg) => {
    const nearEdge = seg.y < band || seg.y > page.height - band;
    const looksLikePageNumber = /^[-‐–—―\s(（]*(p\.?\s*)?\d{1,4}(\s*[\/／]\s*\d{1,4})?[-‐–—―\s)）]*$/i.test(seg.text);
    return !(nearEdge && looksLikePageNumber);
  });
}

/* ---------- 1ページ分: 段組みを考慮した読み順 ---------- */

// 段組み・メモ欄の検出。塊の横方向の占有範囲を集計し、「ほとんどの塊が通らない
// 縦の帯(溝)」を探す。溝の左右どちらにも文章らしい塊が十分あれば、そこで段を分ける。
// 旧実装は溝をページ中央付近(25〜75%)に限っていたため、端に寄ったメモ欄や目次を
// 見逃していた。段をまたぐ塊(見出しなど)が多少あっても溝として認める。
function findPdfGutter(segments, bodySize) {
  if (segments.length < 6) return null;
  const minX = Math.min(...segments.map((s) => s.x0));
  const maxX = Math.max(...segments.map((s) => s.x1));
  const width = Math.ceil(maxX - minX);
  if (width <= 0) return null;

  const cover = new Array(width + 1).fill(0);
  // 1pt刻みで数える。塊の端は内側に丸め、狭い溝(エンデビのメモ欄は本文と約7pt)が
  // 丸め誤差で潰れないようにする。
  segments.forEach((s) => {
    for (let x = Math.ceil(s.x0 - minX); x <= Math.floor(s.x1 - minX) && x <= width; x++) cover[x]++;
  });
  // 段をまたいでよい塊の数(全体の1割まで)
  const allowance = Math.floor(segments.length * 0.1);
  const minGutter = bodySize * 0.6;

  const textLike = (segs) => {
    if (segs.length < 3) return false;
    const lengths = segs.map((s) => s.text.length).sort((a, b) => a - b);
    return lengths[Math.floor(lengths.length / 2)] >= 6;
  };

  let best = null;
  const consider = (startBin, endBin) => {
    const from = minX + startBin;
    const to = minX + endBin;
    if (to - from < minGutter) return;
    const left = segments.filter((s) => s.x1 <= to);
    const right = segments.filter((s) => s.x0 >= from);
    if (left.length && right.length && textLike(left) && textLike(right)) {
      const chars = (segs) => segs.reduce((a, s) => a + s.text.length, 0);
      const score = Math.min(chars(left), chars(right));
      if (!best || score > best.score) best = { from, to, score };
    }
  };
  let runStart = -1;
  for (let x = 0; x <= width + 1; x++) {
    const low = x <= width && cover[x] <= allowance;
    if (low && runStart < 0) runStart = x;
    if (!low && runStart >= 0) {
      // 低い帯の中でも、最も文字の通らない部分だけを溝とする。帯全体を溝にすると、
      // 小さな囲み(数行の注記)そのものまで溝に含めてしまい、囲みの行が左右に
      // 振り分けられてしまう(お迎えには傘が必要の1ページ目で確認)。
      let minCover = Infinity;
      for (let i = runStart; i < x; i++) minCover = Math.min(minCover, cover[i]);
      let subStart = -1;
      for (let i = runStart; i <= x; i++) {
        const isMin = i < x && cover[i] === minCover;
        if (isMin && subStart < 0) subStart = i;
        if (!isMin && subStart >= 0) {
          consider(subStart, i - 1);
          subStart = -1;
        }
      }
      runStart = -1;
    }
  }
  return best;
}

// 段組みを考慮して塊を読み順に並べ、行の配列を返す。溝が見つかった場合は、
// 溝をまたぐ塊(段をまたぐ見出しなど)でページを上下のブロックに区切り、
// ブロックごとに「左の段→右の段」の順に読む。各段の中でも再帰的に溝を探す。
function orderPdfPageLines(page) {
  const blocks = orderPdfSegments(page.segments, page.bodySize, 0);
  const lines = [];
  blocks.forEach((segs) => {
    const blockLines = segmentsToPdfLines(segs);
    blockLines.forEach((line, i) => {
      // ページ・段の先頭は「前の行との間隔」が測れないため、つなぐかどうかの判定は
      // 行末の形だけで行う("soft")。
      if (i === 0) line.boundary = "soft";
      lines.push(line);
    });
  });
  return lines;
}

function orderPdfSegments(segments, bodySize, depth) {
  if (segments.length === 0) return [];
  const gutter = depth < 3 ? findPdfGutter(segments, bodySize) : null;
  if (!gutter) return [segments];

  const mid = (gutter.from + gutter.to) / 2;
  const spanning = segments.filter((s) => s.x0 < gutter.from && s.x1 > gutter.to);
  const others = segments.filter((s) => !spanning.includes(s));
  // 段をまたぐ塊の位置でページを上下に区切る
  const cuts = spanning.map((s) => s.y).sort((a, b) => b - a);
  const zoneOf = (seg) => cuts.filter((y) => seg.y < y).length;

  const result = [];
  for (let zone = 0; zone <= cuts.length; zone++) {
    const zoneSegs = others.filter((s) => zoneOf(s) === zone);
    const left = zoneSegs.filter((s) => (s.x0 + s.x1) / 2 < mid);
    const right = zoneSegs.filter((s) => (s.x0 + s.x1) / 2 >= mid);
    interleavePdfSideNotes(left, right).forEach((part) => {
      orderPdfSegments(part, bodySize, depth + 1).forEach((b) => result.push(b));
    });
    if (zone < cuts.length) {
      const cutY = cuts[zone];
      result.push(spanning.filter((s) => s.y === cutY));
    }
  }
  return result.filter((b) => b.length > 0);
}

// 右の段が本文より狭い「メモ欄・囲み」の場合は、ページの最後にまとめて置くのではなく、
// メモのまとまりごとに、その横にある本文を読み終えた直後に置く(お迎えには傘が必要の
// 「ロスト率」横の注記、エンデビのKP情報欄で確認)。本文の文の途中にメモが割り込まない
// よう、本文側は「文の終わり」か「段落の空き」まで読み進めてから区切る。
// 左右が同じくらいの幅の段組み(本文の2段組)は、従来どおり左の段→右の段の順に読む。
function interleavePdfSideNotes(left, right) {
  if (left.length === 0 || right.length === 0) return [left, right];
  const widthOf = (segs) => Math.max(...segs.map((s) => s.x1)) - Math.min(...segs.map((s) => s.x0));
  if (widthOf(right) >= widthOf(left) * 0.6) return [left, right];

  const byY = (a, b) => b.y - a.y;
  const leftSorted = [...left].sort(byY);
  const rightSorted = [...right].sort(byY);

  // メモ欄を、縦に大きく離れたところでまとまりに分ける
  const groups = [];
  rightSorted.forEach((seg) => {
    const last = groups[groups.length - 1];
    const prev = last && last[last.length - 1];
    if (prev && prev.y - seg.y <= Math.max(prev.size, seg.size) * 2.5) last.push(seg);
    else groups.push([seg]);
  });

  const leftGaps = [];
  for (let i = 1; i < leftSorted.length; i++) leftGaps.push(leftSorted[i - 1].y - leftSorted[i].y);
  const pitch = median(leftGaps.filter((g) => g > 0)) || 12;

  const parts = [];
  let li = 0;
  groups.forEach((group) => {
    const bottom = group[group.length - 1].y;
    const chunk = [];
    // メモの下端と同じ高さまでの本文
    while (li < leftSorted.length && leftSorted[li].y >= bottom - pitch * 0.5) chunk.push(leftSorted[li++]);
    // 文の途中なら、文の終わり・段落の空き・見出しや箇条書きの手前まで読み進める
    while (li < leftSorted.length && chunk.length > 0) {
      const last = chunk[chunk.length - 1];
      const next = leftSorted[li];
      const nextStartsNew =
        PDF_ITEM_START_RE.test(next.text) || PDF_HEADING_START_RE.test(next.text) || /^[「『]/.test(next.text);
      // 「」で終わる行は文の途中のこともある(「…我々が「国家」/規模になる…」)ため、
      // 閉じかっこで区切るのは次の行が新しい台詞・項目で始まる場合に限る
      if (/[。．！？!?…♪]$/.test(last.text)) break;
      if (/[」』）)】]$/.test(last.text) && nextStartsNew) break;
      if (last.y - next.y > pitch * 1.6) break;
      if (nextStartsNew) break;
      chunk.push(leftSorted[li++]);
    }
    parts.push(chunk, group);
  });
  parts.push(leftSorted.slice(li));
  return parts.filter((p) => p.length > 0);
}

// 1つの段(ブロック)の塊を行にまとめ、行ごとの位置情報と、前の行との間隔から
// 決まる区切りの種類(normal:通常の行送り / para:段落の空き)を付ける。
function segmentsToPdfLines(segments) {
  const rows = [];
  [...segments]
    .sort((a, b) => b.y - a.y || a.x0 - b.x0)
    .forEach((seg) => {
      const row = rows.find((r) => Math.abs(r.y - seg.y) <= Math.max(r.size, seg.size) * 0.5);
      if (row) {
        row.segs.push(seg);
        row.size = Math.max(row.size, seg.size);
      } else {
        rows.push({ y: seg.y, size: seg.size, segs: [seg] });
      }
    });

  const lines = rows.map((row) => {
    row.segs.sort((a, b) => a.x0 - b.x0);
    // 同じ段の中で横に離れた塊(表の項目と値など)は、全角スペースで区切って1行にする
    const text = row.segs.map((s) => s.text).join("　");
    return {
      text,
      y: row.y,
      size: row.size,
      x0: row.segs[0].x0,
      x1: Math.max(...row.segs.map((s) => s.x1)),
      boundary: "normal",
    };
  });
  if (lines.length === 0) return lines;

  const pitches = [];
  for (let i = 1; i < lines.length; i++) {
    const g = lines[i - 1].y - lines[i].y;
    if (g > 0) pitches.push(g / lines[i].size);
  }
  // 行送りは文字サイズに対する比で見る(見出しなど大きい文字の行が混ざっても崩れないように)
  const typicalPitch = median(pitches) || 1.5;
  const left = Math.min(...lines.map((l) => l.x0));
  const right = Math.max(...lines.map((l) => l.x1));
  lines.forEach((line, i) => {
    // 「行末まで詰まっている(=折り返し)」かどうかは、段全体で一番長い行ではなく、
    // 前後3行の同じ文字サイズの行と比べて判定する。エンデビの秘匿HOのように、
    // 囲みの見出しだけが少し長く、その下の箇条書きが手動改行で20ptほど手前で
    // 折り返されている場合に、箇条書きの行が「詰まっていない」と誤判定され、
    // 文の途中で改行が残っていた(2026-09-28、Mikotoの実機確認で判明)。
    // ただし、近くの行がそろって短い(項目の一覧など)場合は折り返しとはみなさない。
    // 禁則処理(行頭に来られない文字の追い出し)で、折り返した行でも1〜2文字分
    // 手前で終わることがあるため、2.5文字分の余裕をみる(イクテュエスで確認)。
    // 1行しかない段(見出しなど)は、比べる相手がいないので折り返しとはみなさない。
    const neighbors = lines.filter(
      (l, j) => Math.abs(i - j) <= 3 && Math.abs(l.size - line.size) <= Math.min(l.size, line.size) * 0.15
    );
    const localRight = Math.max(...neighbors.map((l) => l.x1));
    const wideEnough = right > left && (localRight - left) / (right - left) >= 0.8;
    line.full = neighbors.length >= 2 && wideEnough && line.x1 >= localRight - line.size * 2.5;
    // 行末近く(残り4文字以内)の日本語の間にだけ入っている半角スペースは、両端揃えの
    // 名残とみられる(お迎えには傘が必要で、ほぼ全行の同じ位置に「シ ノーソ」
    // 「イシスから 授け」のように入っていた)。折り返した行に限って取り除く。
    if (line.full) line.text = line.text.replace(PDF_LINE_END_SPACE_RE, "");
    // 段の左端から1文字分ほど右から始まる行は、1文字下げ(段落の始まり)とみなす
    // (2026-11-25、Mikoto要望。区切りの判定はpdfLineSeparator)。PDFの字下げは空白文字
    // ではなく文字の位置で表されるため、位置で判定する。中央寄せの見出しなど、
    // 大きく右にずれた行は含めない。
    const shift = (line.x0 - left) / line.size;
    line.indented = shift >= 0.6 && shift <= 1.6;
    if (i === 0) return;
    const pitch = (lines[i - 1].y - line.y) / line.size;
    if (pitch > typicalPitch * 1.6) line.boundary = "para";
  });
  return lines;
}

/* ---------- 全ページ横断: 行をつないで本文にする ---------- */

// 文の終わりとみなす行末
const PDF_TERMINAL_RE = /[。．！？!?」』）)】〉》〕…‥♪☆★]$/;
// 箇条書き・項目の始まりとみなす行頭
const PDF_ITEM_START_RE = /^([・●○〇◯■□◆◇▼▽▲△▶▷►★☆※→⇒↓↑←⇩＊*♦•◎✓]|\d+[\.．)）]|[０-９]+[．）]|[①-⑳]|[【《〈])/;
// 見出しに使われやすい記号で始まる行
const PDF_HEADING_START_RE = /^[■□◆◇▼▽▲△▶▷►★☆●○◎【《〈｜|]/;
// 「」『』(で始まる行(台詞など)
const PDF_BRACKET_START_RE = /^[「『（(〔]/;
// 「項目名：値」の形の行(直前の行とはつながない)
const PDF_LABEL_LINE_RE = /^[^。、]{1,12}[：:]/;
// 目次の行(「見出し ──── 12」)
const PDF_TOC_LINE_RE = /([─―…‥・.．]{3,}|[─―]{2,})\s*\d+$/;

function joinPdfLines(lines) {
  let result = "";
  let prev = null;
  lines.forEach((line) => {
    if (!prev) {
      result = line.text;
      prev = line;
      return;
    }
    let sep = pdfLineSeparator(prev, line);
    // 英文の行どうしをつなぐときは、単語がくっつかないよう半角スペースを挟む
    if (sep === "" && /[A-Za-z0-9.,;:!?)]$/.test(prev.text) && /^[A-Za-z0-9(]/.test(line.text)) sep = " ";
    result += sep + line.text;
    prev = line;
  });
  return result;
}

// 前の行と次の行の間に入れる区切り("":つなぐ / "\n":改行 / "\n\n":段落)を決める。
// 1文字下げの行(cur.indented)は段落の始まりにする(2026-11-25、Mikoto要望)。ただし、
// これまでの規則で「文の途中」としてつないでいた行は、前の行が文の終わり(句点など)で
// 終わっていない限りつないだままにする。検証用PDF9本で確かめたところ、箇条書き・注記の
// 2行目以降(ぶら下げ字下げ)や、段の左端がずれた囲みの中の行が「1文字下げ」と判定され、
// 「飲み会を|開催しようとする」のように文の途中で段落が切れていたため。
// 文の終わりの判定には、閉じかっこ(」』）など)は含めない。「これが「魂」|であり」
// 「《目星》|を判定」のように、文の途中のかっこ閉じが行末に来ることが多いため。
const PDF_SENTENCE_END_RE = /[。．！？!?♪]$/;
function pdfLineSeparator(prev, cur) {
  const sep = pdfLineSeparatorBase(prev, cur);
  if (!cur.indented || sep === "\n\n") return sep;
  if (sep === "" && !PDF_SENTENCE_END_RE.test(prev.text)) return sep;
  return "\n\n";
}

function pdfLineSeparatorBase(prev, cur) {
  if (cur.boundary === "para") return "\n\n";
  const prevEnd = prev.text;
  const terminal = PDF_TERMINAL_RE.test(prevEnd);
  const itemStart = PDF_ITEM_START_RE.test(cur.text) || PDF_LABEL_LINE_RE.test(cur.text);
  const bracketStart = PDF_BRACKET_START_RE.test(cur.text);
  const toc = PDF_TOC_LINE_RE.test(prevEnd);
  // 文字サイズが明らかに違う行(見出しと本文など)はつながない
  const sameSize = Math.abs(prev.size - cur.size) <= Math.min(prev.size, cur.size) * 0.15;

  // 行末まで文字が詰まっている行は、折り返しとみなして次の行とつなぐ。
  // ただし、文が終わっていて次が台詞や箇条書きで始まる場合は区切る。
  const continues = sameSize && prev.full && !toc && !itemStart && !(terminal && bracketStart);

  if (cur.boundary === "soft") {
    // ページ・段の変わり目: 文の途中で切れているときだけつなぐ
    return continues ? "" : "\n\n";
  }
  if (continues) return "";
  if (!sameSize || terminal || toc || itemStart) return "\n";
  // 「■描写」「〇PCが〜に気がつく」のような見出し・項目の行は、読点で終わっていない
  // 限り次の行とつながない(お迎えには傘が必要で確認)
  if ((PDF_HEADING_START_RE.test(prevEnd) || PDF_ITEM_START_RE.test(prevEnd)) && !/[、，,]$/.test(prevEnd)) return "\n";
  // 行末まで届いていないが文が終わっていない行(手動の改行)。
  // 読点で終わる行・十分に長い行は文の途中とみなしてつなぐ。見出しのような
  // 短い行や「項目名：値」の行は改行のまま残す。
  if (PDF_LABEL_LINE_RE.test(prevEnd)) return "\n";
  if (/[、，,]$/.test(prevEnd)) return bracketStart ? "\n" : "";
  if (prevEnd.length >= 15 && !bracketStart) return "";
  return "\n";
}

function median(nums) {
  if (nums.length === 0) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// 本ツールで書き出したHTML(隠しJSONつき、5.15)から編集データを取り出す。
function parseToolExportedHtml(htmlString) {
  const doc = new DOMParser().parseFromString(htmlString, "text/html");
  const scriptEl = doc.getElementById(STATE_SCRIPT_ID);
  if (!scriptEl) {
    throw new Error("本ツールで書き出した編集用データを含んでいないHTMLです");
  }
  let data;
  try {
    data = JSON.parse(scriptEl.textContent);
  } catch (e) {
    throw new Error("編集データの解析に失敗しました");
  }
  // 読み込んだHTMLは第三者が作った可能性のある外部データとして扱い、必ず洗浄する
  // (2026-07-27のセキュリティ点検で、細工したHTMLを読み込ませると本文中の
  // イベントハンドラ属性(<img onerror=...>など)が実行できてしまうことを確認したため)。
  data.bodyHtml = sanitizeLoadedBodyHtml(data.bodyHtml || "");
  data.npcs = sanitizeLoadedNpcs(data.npcs);
  return data;
}

/* ============================================================
 * 読み込んだHTMLの洗浄(2026-07-27、セキュリティ点検にもとづく対策)
 *
 * 本文は innerHTML で流し込むため、外部ファイル由来のHTMLをそのまま入れると
 * イベントハンドラ属性による任意コード実行(XSS)が成立してしまう。さらに、
 * 汚染された本文はそのまま書き出しファイルにも引き継がれ、卓のメンバーへ配布した
 * 先でも実行されうる。そこで、本ツールが実際に生成しうるタグ・属性だけを許可する
 * ホワイトリスト方式で洗浄する(許可外は削除。未知のタグは中身のテキストを残して
 * タグだけ剥がすので、シナリオ本文が失われることはない)。
 * ========================================================== */

// 本ツールが本文中に生成するタグ(5.4・5.6・5.12・5.13で使うもの)
const ALLOWED_BODY_TAGS = new Set([
  "P", "DIV", "BR", "SPAN", "STRONG", "EM", "B", "I", "U", "A", "BUTTON",
]);

// 中身ごと捨てるタグ(テキストとして残すとかえって不自然・危険なもの)
const DROPPED_BODY_TAGS = new Set([
  "SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "LINK", "META", "BASE",
  "FORM", "INPUT", "TEXTAREA", "SELECT", "OPTION", "IMG", "SVG", "MATH",
  "VIDEO", "AUDIO", "SOURCE", "TRACK", "CANVAS", "TEMPLATE", "NOSCRIPT",
]);

// 本ツールが使う属性(これ以外はon*属性含めすべて削除する)
const ALLOWED_BODY_ATTRS = new Set([
  "class", "style", "type",
  "data-hid", "data-level", "data-cpid", "data-link-type", "data-target", "data-copy-text",
]);

// data-hid / data-cpid などのIDは、後でセレクタや書き出しの属性値に埋め込まれるため、
// 英数字・ハイフン・アンダースコアだけに正規化する(引用符などを混ぜられないようにする)。
function safeIdValue(value, fallbackPrefix) {
  const cleaned = String(value == null ? "" : value).replace(/[^A-Za-z0-9_-]/g, "");
  return cleaned || uid(fallbackPrefix);
}

// styleは本ツール自身がmargin-left/margin-bottomを書き込むため属性ごとは消せない。
// url()など外部参照を招く記法を含むものだけ落とす。
function safeStyleValue(value) {
  const v = String(value || "");
  if (/url\s*\(|expression\s*\(|javascript:|@import|<|\\/i.test(v)) return "";
  return v;
}

function sanitizeLoadedBodyHtml(htmlString) {
  const doc = new DOMParser().parseFromString(
    "<div id=\"__root\">" + String(htmlString || "") + "</div>",
    "text/html"
  );
  const root = doc.getElementById("__root");
  if (!root) return "";

  // 子孫を書き換えながら走査するため、先に配列化してから処理する。
  Array.from(root.querySelectorAll("*")).forEach((node) => {
    if (!node.isConnected) return; // 親ごと削除済み

    if (DROPPED_BODY_TAGS.has(node.tagName)) {
      node.remove();
      return;
    }

    if (!ALLOWED_BODY_TAGS.has(node.tagName)) {
      // 未知のタグは中身(本文テキスト)だけ残してタグを剥がす。
      const parent = node.parentNode;
      if (!parent) return;
      while (node.firstChild) parent.insertBefore(node.firstChild, node);
      node.remove();
      return;
    }

    Array.from(node.attributes).forEach((attr) => {
      const name = attr.name.toLowerCase();
      if (!ALLOWED_BODY_ATTRS.has(name)) {
        // on*属性・src・formactionなどはここですべて落ちる。
        node.removeAttribute(attr.name);
        return;
      }
      if (name === "style") {
        const safe = safeStyleValue(attr.value);
        if (safe) node.setAttribute("style", safe);
        else node.removeAttribute("style");
      } else if (name === "data-hid") {
        node.setAttribute("data-hid", safeIdValue(attr.value, "h"));
      } else if (name === "data-cpid") {
        node.setAttribute("data-cpid", safeIdValue(attr.value, "cp"));
      } else if (name === "data-target") {
        node.setAttribute("data-target", safeIdValue(attr.value, "t"));
      } else if (name === "data-level") {
        node.setAttribute("data-level", String(clampLevel(parseInt(attr.value, 10) || 1)));
      }
    });

    // 内部リンクのhrefは同一ページ内アンカーだけに限定する(javascript:等を排除)。
    if (node.tagName === "A") {
      const target = node.getAttribute("data-target");
      node.setAttribute("href", "#" + (target || ""));
    }
    // ボタンはtype="button"以外にしない(フォーム送信等を起こさせない)。
    if (node.tagName === "BUTTON") node.setAttribute("type", "button");
  });

  return root.innerHTML;
}

// NPCカードのデータは表示時にテキストとして扱われるため中身の文字列は問題ないが、
// idだけはセレクタ・属性値に埋め込まれるため正規化する。
// 2026-11-20の点検で、細工したファイルの値の型(配列であるべき所に文字列・オブジェクト等)に
// よって描画処理が例外で止まること、Object.assignで"__proto__"キーまでコピーされることを
// 確認したため、本ツールが使うフィールドだけを決まった型で組み立て直す方式に変更した。
function sanitizeLoadedNpcs(npcs) {
  if (!Array.isArray(npcs)) return [];
  const str = (v) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
  const rows = (list, keys) =>
    (Array.isArray(list) ? list : [])
      .filter((r) => r && typeof r === "object")
      .map((r) => {
        const out = {};
        keys.forEach((k) => { out[k] = str(r[k]); });
        return out;
      });
  return npcs
    .filter((npc) => npc && typeof npc === "object")
    .map((npc) => ({
      id: safeIdValue(npc.id, "npc"),
      name: str(npc.name),
      profile: str(npc.profile),
      commandPrefix: npc.commandPrefix === "CC" ? "CC" : "CCB",
      params: rows(npc.params, ["label", "value"]),
      status: rows(npc.status, ["label", "value", "max"]),
      skills: rows(npc.skills, ["command", "label"]),
    }));
}

function finishLoad(fileName, kindLabel) {
  state.loaded = true;
  el.loadStatus.textContent = `読み込み済み: ${fileName}(${kindLabel})`;
  el.sectionLoad.hidden = true;
  el.btnLoadCancel.hidden = true;
  resumeExcludeKey = null;
  el.modeSwitch.hidden = false;
  el.exportBar.hidden = false;
  el.sidebarOpenBtn.hidden = false;
  clearSearchHighlights();
  syncAllHeadingIndents();
  // 新しいファイルを読み込んだら、それ以前の編集内容に戻れても意味がないため
  // 元に戻す履歴もリセットする(2026-07-25)。
  undoStack = [];
  updateUndoButton();
  // 別のシナリオを読み込んだ状態で前のシナリオのHTMLを上書きしてしまわないよう、
  // 保存先も一度手放す(同じファイルを開き直した場合のみ、この直後に引き継がれる。5.14)。
  htmlFileHandle = null;
  updateExportUi();
  setMode("edit");
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    // シングルクォートも落とす(属性値を'...'で囲む箇所に備えた保険。2026-07-27)
    .replace(/'/g, "&#39;");
}

/* ============================================================
 * 編集⇄プレビュー モード切替(5.2)
 * ========================================================== */

function setMode(mode) {
  state.mode = mode;
  document.body.classList.toggle("mode-edit", mode === "edit");
  document.body.classList.toggle("mode-preview", mode === "preview");
  el.btnModeEdit.classList.toggle("is-active", mode === "edit");
  el.btnModePreview.classList.toggle("is-active", mode === "preview");
  el.sectionEditor.hidden = mode !== "edit";
  el.sectionPreview.hidden = mode !== "preview";
  updateRibbonVisibility();
  closeSidebar();

  if (mode === "preview") {
    renderPreview();
  }
  renderSidebarBody();
}

el.btnModeEdit.addEventListener("click", () => setMode("edit"));
el.btnModePreview.addEventListener("click", () => setMode("preview"));

/* ============================================================
 * ハンバーガーメニュー(サイドバードロワー)
 * ========================================================== */

function openSidebar() {
  renderSidebarBody();
  el.sidebar.hidden = false;
  el.sidebarBackdrop.hidden = false;
}

function closeSidebar() {
  // メニューを閉じたら、開いていた編集用トグルは畳んだ状態に戻す
  // (次に開いたときに前回の展開状態が残らないようにするため、5章UI要望、2026-07-24)。
  outlineOpenHid = null;
  npcOpenId = null;
  el.sidebar.hidden = true;
  el.sidebarBackdrop.hidden = true;
}

el.sidebarOpenBtn.addEventListener("click", openSidebar);
el.sidebarCloseBtn.addEventListener("click", closeSidebar);
el.sidebarBackdrop.addEventListener("click", closeSidebar);

// ハンバーガーメニューには、モードに応じて2つのセクションを縦に並べる
// (編集モード: アウトライン+NPC管理、プレビューモード: 目次+NPCカード。5.2参照)。
function renderSidebarBody() {
  el.sidebarBody.innerHTML = "";
  if (state.mode === "edit") {
    // 旧「編集ツール」セクション(空行削除・検索・一括置換)は、サイドバーが長くなりすぎたため
    // 上部リボンと検索バーへ移した(2026-07-27、Mikoto要望。5.3・5.16参照)。
    el.sidebarBody.appendChild(buildSidebarSection("アウトライン", renderOutlineView));
    el.sidebarBody.appendChild(buildSidebarSection("NPC管理", renderNpcManageView));
  } else {
    el.sidebarBody.appendChild(buildSidebarSection("目次", renderTocList));
    el.sidebarBody.appendChild(buildSidebarSection("NPCカード", renderNpcCardView));
  }
  // ファイル操作はメニューの最下部に置く(2026-07-27、Mikoto要望)。
  el.sidebarBody.appendChild(buildSidebarSection("ファイル", renderFileToolsView));
}

// ホーム画面に追加した状態(スタンドアロン表示)ではブラウザのリロードが使えず、
// 一度ファイルを読み込むと別のファイルに切り替えられなくなるため、メニュー最下部から
// 読み込み直せるようにする(2026-07-27、Mikoto要望)。あわせて、シーンごとに分かれた
// TXTを後から継ぎ足せるよう「追加で読み込む」も用意している。
function renderFileToolsView(container) {
  const current = document.createElement("p");
  current.className = "edit-tools__note";
  current.textContent = state.meta.sourceFileName
    ? `現在: ${state.meta.sourceFileName}`
    : "現在: (ファイル未読み込み)";
  container.appendChild(current);

  // 「別のファイルに入れ替える」はブランドカラー(btn--primary)で目立たせて上に置き、「ファイルを追加で読み込む」をその下に置く(2026-12-04、Mikoto要望。
  // 以前は追加→入れ替え→取扱説明書の順に同じ見た目のボタンが3つ並び、見分けにくかった)。
  // 「末尾に追加」「入れ替え」の違いは、この2つを隣り合わせに並べた対比で伝える
  // (ラベルはボタン内で折り返さない長さに収める。2026-07-27、Mikoto要望)。
  const reloadBtn = document.createElement("button");
  reloadBtn.type = "button";
  reloadBtn.className = "btn btn--primary btn--block";
  reloadBtn.textContent = "別のファイルに入れ替える";
  reloadBtn.addEventListener("click", openSwitchScreen);
  container.appendChild(reloadBtn);

  const appendBtn = document.createElement("button");
  appendBtn.type = "button";
  appendBtn.className = "btn btn--secondary btn--block";
  appendBtn.textContent = "ファイルを追加で読み込む";
  appendBtn.addEventListener("click", () => {
    pendingLoadMode = "append";
    el.fileInput.click();
  });
  container.appendChild(appendBtn);

  // ファイル操作のボタンと取扱説明書のボタンの間に区切り線を入れて、別の種類の
  // 操作だとわかるようにする(2026-12-04、Mikoto要望)
  const divider = document.createElement("hr");
  divider.className = "file-tools__divider";
  container.appendChild(divider);

  // 取扱説明書(manual.html)はメニューの最下部から別タブで開く(2026-09-29、Mikoto要望。CClogと同じ形式)
  const manualLink = document.createElement("a");
  manualLink.className = "btn btn--secondary btn--block";
  manualLink.href = "manual.html";
  manualLink.target = "_blank";
  manualLink.rel = "noopener";
  manualLink.textContent = "📖 取扱説明書を開く";
  container.appendChild(manualLink);
}

// 「別のファイルに入れ替える」(2026-10-16、Mikoto要望): 新しいファイルを開くだけでなく、
// 自動保存の履歴(前回の続き、5.17)からも選べるよう、読み込み画面に戻す(CClogの
// 「別のファイルを読み込む」と同じ方式)。入れ替える前に今のシナリオを自動保存して履歴に
// 残すため、破棄の確認ダイアログは出さない(Mikoto選択)。自動保存できない環境
// (プライベートブラウズ等)のときだけ、従来どおり破棄の確認を出す。
let switchReturnScrollY = 0;

async function openSwitchScreen() {
  closeSidebar();
  clearTimeout(autosaveTimer);
  const saved = await runAutosave();
  if (!saved) {
    const ok = window.confirm(
      "この環境では自動保存が使えないため、現在の編集内容は履歴に残りません。破棄して別のファイルに入れ替えますか?\n" +
        "(書き出していない見出し・NPC・装飾はすべて失われます)"
    );
    if (!ok) return;
  }
  switchReturnScrollY = window.scrollY;
  if (!el.findBar.hidden) setFindBarOpen(false);
  el.sectionEditor.hidden = true;
  el.sectionPreview.hidden = true;
  el.miniToolbar.hidden = true;
  el.modeSwitch.hidden = true;
  el.exportBar.hidden = true;
  el.sidebarOpenBtn.hidden = true;
  el.sectionLoad.hidden = false;
  el.btnLoadCancel.hidden = false;
  el.loadStatus.textContent = saved
    ? `編集中の「${state.meta.sourceFileName}」は自動保存しました。あとから「前回の続き」で開き直せます。`
    : `編集中: ${state.meta.sourceFileName}`;
  // 入れ替え先の候補なので、いま開いているシナリオは一覧から外す(Mikoto選択)
  resumeExcludeKey = state.meta.sourceFileName || "シナリオ";
  await renderResumePanel();
  window.scrollTo(0, 0);
}

// 何も選ばずに、編集中のシナリオへ戻る
function closeSwitchScreen() {
  el.sectionLoad.hidden = true;
  el.btnLoadCancel.hidden = true;
  el.modeSwitch.hidden = false;
  el.exportBar.hidden = false;
  el.sidebarOpenBtn.hidden = false;
  el.loadStatus.textContent = `読み込み済み: ${state.meta.sourceFileName}`;
  resumeExcludeKey = null;
  setMode(state.mode);
  window.scrollTo(0, switchReturnScrollY);
}

el.btnLoadCancel.addEventListener("click", closeSwitchScreen);

function buildSidebarSection(title, renderFn) {
  const section = document.createElement("div");
  section.className = "sidebar-section";
  const heading = document.createElement("h3");
  heading.className = "sidebar-section__title";
  heading.textContent = title;
  section.appendChild(heading);
  const body = document.createElement("div");
  section.appendChild(body);
  renderFn(body);
  return section;
}

/* ============================================================
 * 空行の挿入(5.20、2026-08-13、Mikoto要望)
 *
 * 5.20で「空行=段落の区切り」の規則を導入し、読み込み時に空行が自動的に段落へ
 * 変換されるようになったため、以前あった「空行の一括削除」ボタン(5章UI要望、
 * 2026-07-24)の出番が減った。代わりに、シーンの区切りなど意図的に大きめの余白を
 * 入れたいときのために、カーソル位置に実際の空行(空の段落)を1つ挿入するボタンに
 * 置き換えた。
 *
 * 本文を分断しない非破壊的な操作にするため、文字の途中には挿入しない。カーソルが
 * 段落の先頭にあればその段落の「前」に、それ以外の位置(段落の途中・末尾)なら
 * その段落の「後」に、空の段落を挿入する。
 * ========================================================== */

// 選択不要な常時押せるボタン(検索・空行挿入)なので、data-action系のボタンと違い
// updateRibbonActionButtonsの対象外。ただしカーソル位置は必要なため、mousedownの
// 時点で保持しておく(クリック時にはボタンへのフォーカス移動で選択が失われるため)。
let insertEmptyLineRange = null;
el.btnInsertEmptyLine.addEventListener("mousedown", (e) => {
  if (e.cancelable) e.preventDefault();
  const sel = window.getSelection();
  insertEmptyLineRange = sel && sel.rangeCount > 0 && el.editorBody.contains(sel.getRangeAt(0).startContainer)
    ? sel.getRangeAt(0).cloneRange()
    : null;
});

// カーソルがコピー範囲の先頭(1段落目の文頭)にあれば、そのコピー範囲(.cp-wrap)を返す。
// Enterで分けたコピー範囲の2段落目以降(前の段落に同じコピー範囲が続いている)は対象外。
function copyWrapStartingAtCaret(range) {
  if (!range.collapsed) return null;
  const wrap = findAncestorMark(range.startContainer, (n) => n.classList && n.classList.contains("cp-wrap"));
  if (!wrap) return null;
  const target = wrap.querySelector(".cp-target");
  if (!target) return null;
  const atStart = target.contains(range.startContainer)
    ? caretIsAtBlockStart(range, target)
    : range.startContainer === wrap && range.startOffset === 0;
  if (!atStart) return null;
  const chain = Array.from(el.editorBody.querySelectorAll(`.cp-wrap[data-cpid="${wrap.dataset.cpid}"]`));
  return chain[0] === wrap ? wrap : null;
}

// 段落 block の前後の段落が同じコピー範囲(同じcpid)でつながっていれば、そのcpidを返す。
function sharedCopyRangeAround(block) {
  const prev = block.previousElementSibling;
  const next = block.nextElementSibling;
  if (!prev || !next) return null;
  const prevWraps = prev.querySelectorAll(".cp-wrap");
  const nextWrap = next.querySelector(".cp-wrap");
  const lastPrev = prevWraps[prevWraps.length - 1];
  if (!lastPrev || !nextWrap) return null;
  return lastPrev.dataset.cpid && lastPrev.dataset.cpid === nextWrap.dataset.cpid ? lastPrev.dataset.cpid : null;
}

// block の先頭から node の直前までの範囲。
function rangeBeforeNode(node, block) {
  const r = document.createRange();
  r.setStart(block, 0);
  r.setEndBefore(node);
  return r;
}

el.btnInsertEmptyLine.addEventListener("click", () => {
  if (!state.loaded) return;
  const range = insertEmptyLineRange;
  insertEmptyLineRange = null;

  // カーソル位置が拾えない場合(未クリック状態からの操作など)は、本文の末尾に足す。
  const block = range ? closestBlock(range.startContainer) : null;
  const anchor = (block && block !== el.editorBody) ? block : el.editorBody.lastElementChild;
  if (!anchor) return;

  // コピー範囲の先頭にカーソルがあるときは、コピー範囲の直前に空行を挟む
  // (2026-09-28、Mikoto報告: コピー範囲が段落の途中から始まっていると、段落の先頭では
  // ないと判定されて空行が段落の後ろ=コピー範囲の1段落目と2段落目の間に入り、
  // コピー範囲が分断されていた)。コピー範囲の前に同じ段落の文章があれば、そこで段落を
  // 分けてから間に空行を入れる。
  const copyWrap = range ? copyWrapStartingAtCaret(range) : null;
  const splitBeforeCopy = !!(copyWrap && copyWrap.parentNode === anchor
    && rangeTextForPosition(rangeBeforeNode(copyWrap, anchor)) !== "");
  const insertBefore = !!copyWrap
    || (range && anchor === closestBlock(range.startContainer) && caretIsAtBlockStart(range, anchor));

  // 段落の途中にカーソルがあるときは、カーソルの位置で段落を分けて間に空行を入れる
  // (2026-09-28、Mikoto要望。以前は文章を分断しないよう段落の後ろに入れていた)。
  // コピー範囲の中ならEnterと同じsplitCopyWrapAtCaretで分け、空行は下の
  // sharedCopyRangeAroundでコピー範囲の一部になる。見出しの中では見出しを分けず、
  // これまでどおり見出しの後ろに入れる。
  let splitAtCaret = null;
  if (range && range.collapsed && !insertBefore && anchor === closestBlock(range.startContainer)
      && !findAncestorMark(range.startContainer, (n) => n.classList && n.classList.contains("h-mark"))) {
    const wrapAtCaret = findAncestorMark(range.startContainer, (n) => n.classList && n.classList.contains("cp-wrap"));
    const wrapTarget = wrapAtCaret && wrapAtCaret.querySelector(".cp-target");
    if (wrapTarget && wrapTarget.contains(range.startContainer)) {
      if (!caretIsAtBlockStart(range, wrapTarget) && hasLineContentAfterCaret(range, wrapTarget)) {
        splitAtCaret = () => splitCopyWrapAtCaret(wrapAtCaret, range);
      }
    } else if (!wrapAtCaret && hasLineContentAfterCaret(range, anchor)) {
      splitAtCaret = () => splitPlainBlockAtCaret(anchor, range);
    }
  }

  const blank = document.createElement(anchor.tagName === "DIV" ? "div" : "p");
  blank.appendChild(document.createElement("br"));
  // splitPlainBlockAtCaretと同じ理由で、見出しレベルのインデントを引き継ぐ。
  blank.style.marginLeft = anchor.style.marginLeft;

  pushUndoSnapshot();
  if (splitAtCaret) {
    splitAtCaret();
    // 分けた後半の段落にコピー範囲が移っていれば、継ぎ目・下マージンを整え直す
    const tail = anchor.nextElementSibling;
    if (tail) tail.querySelectorAll(".cp-wrap").forEach((w) => { if (w.dataset.cpid) syncCopyWrapChain(w.dataset.cpid); });
    // 前半の段落にコピー範囲が残っていなければ、継ぎ目用に0にしていた下マージンを戻す
    if (!anchor.querySelector(".cp-wrap")) anchor.style.marginBottom = "";
  }
  if (splitBeforeCopy) {
    const head = document.createElement(anchor.tagName === "DIV" ? "div" : "p");
    head.style.marginLeft = anchor.style.marginLeft;
    while (anchor.firstChild && anchor.firstChild !== copyWrap) head.appendChild(anchor.firstChild);
    trimTrailingLineBreaks(head);
    anchor.parentNode.insertBefore(head, anchor);
  }
  anchor.parentNode.insertBefore(blank, insertBefore ? anchor : anchor.nextSibling);

  // 複数段落にまたがるコピー範囲の段落と段落の間に入る場合は、空行も同じコピー範囲の
  // 一部にして、コピー範囲が分かれないようにする(2026-09-28、Mikoto要望)。
  let caretHost = blank;
  const chainId = sharedCopyRangeAround(blank);
  if (chainId) {
    blank.textContent = "";
    const wrap = wrapAsCpTarget(document.createDocumentFragment(), chainId);
    const target = wrap.querySelector(".cp-target");
    ensureCopyTargetHeight(target);
    blank.appendChild(wrap);
    syncCopyWrapChain(chainId);
    caretHost = target;
  }

  const sel = window.getSelection();
  const caret = document.createRange();
  caret.setStart(caretHost, 0);
  caret.collapse(true);
  sel.removeAllRanges();
  sel.addRange(caret);

  scheduleAutoRender();
});

/* ============================================================
 * コピー範囲の分割(5.12、2026-09-28、Mikoto要望)
 *
 * 1つのコピー範囲を、カーソルの位置で2つの別々のコピー範囲(それぞれにコピーボタン)に
 * 分ける。以前は、いったん全体を解除してから2つの範囲を設定し直す必要があった。
 * 段落の途中にカーソルがあれば、その位置で段落ごと分ける(Enterによる分割と同じ
 * splitCopyWrapAtCaretを使う)。段落の先頭・末尾にカーソルがあれば、文章は分けずに
 * その段落の前・後ろの境目で分ける。後半側には新しいcpidを振る。
 * 操作方法は空行挿入ボタンと同じく、カーソル位置をmousedownの時点で保持しておく。
 * ========================================================== */

let splitCopyRange = null;
el.btnSplitCopy.addEventListener("mousedown", (e) => {
  if (e.cancelable) e.preventDefault();
  const sel = window.getSelection();
  splitCopyRange = sel && sel.rangeCount > 0 && el.editorBody.contains(sel.getRangeAt(0).startContainer)
    ? sel.getRangeAt(0).cloneRange()
    : null;
});

el.btnSplitCopy.addEventListener("click", () => {
  if (!state.loaded) return;
  const range = splitCopyRange;
  splitCopyRange = null;
  // 範囲選択が残っていても、選択中の文字を消さないよう開始位置のカーソルとして扱う
  if (range && !range.collapsed) range.collapse(true);
  const wrap = range && findAncestorMark(range.startContainer, (n) => n.classList && n.classList.contains("cp-wrap"));
  const target = wrap && wrap.querySelector(".cp-target");
  if (!target || !target.contains(range.startContainer)) {
    showToast("コピー範囲の中の、分けたい位置にカーソルを置いてから押してください", true);
    return;
  }
  const oldId = wrap.dataset.cpid;
  const chain = () => Array.from(el.editorBody.querySelectorAll(`.cp-wrap[data-cpid="${oldId}"]`));
  const idx = chain().indexOf(wrap);
  const atStart = caretIsAtBlockStart(range, target);
  const atEnd = !hasLineContentAfterCaret(range, target);

  // 後半側の先頭になるコピー範囲の段落を決める
  let firstOfSecond = null;
  if (atStart) {
    firstOfSecond = idx > 0 ? wrap : null;
  } else if (atEnd) {
    firstOfSecond = chain()[idx + 1] || null;
  } else {
    firstOfSecond = "split";
  }
  if (!firstOfSecond) {
    showToast("コピー範囲の先頭・末尾では分割できません。途中にカーソルを置いてください", true);
    return;
  }

  pushUndoSnapshot();
  if (firstOfSecond === "split") {
    const p = wrap.parentNode;
    if (!splitCopyWrapAtCaret(wrap, range)) return;
    const newP = p.nextSibling;
    // コピー範囲の後ろに同じ段落の文章が続いていた場合は、後半側の段落へ一緒に移す
    while (wrap.nextSibling) {
      if (wrap.nextSibling.classList && wrap.nextSibling.classList.contains("cp-btn")) { wrap.nextSibling.remove(); continue; }
      newP.appendChild(wrap.nextSibling);
    }
    firstOfSecond = newP.querySelector(".cp-wrap");
  }

  cpCounter++;
  const newId = "cp_" + cpCounter + "_" + Date.now().toString(36);
  const all = chain();
  all.slice(all.indexOf(firstOfSecond)).forEach((w) => {
    w.dataset.cpid = newId;
    w.querySelectorAll("[data-cpid]").forEach((n) => { n.dataset.cpid = newId; });
  });
  syncCopyWrapChain(oldId);
  syncCopyWrapChain(newId);

  const newTarget = firstOfSecond.querySelector(".cp-target");
  const sel = window.getSelection();
  const caret = document.createRange();
  caret.setStart(newTarget, 0);
  caret.collapse(true);
  sel.removeAllRanges();
  sel.addRange(caret);

  showToast("コピー範囲を2つに分割しました");
  scheduleAutoRender();
});

/* ============================================================
 * リボンを常に画面上部に表示する(5.3、2026-09-28、Mikoto要望・iPhone/iPad実機)
 *
 * ヘッダー・リボン・検索バー(.app-chrome)はposition: stickyで上部に固定しているが、
 * iOS/iPadOSのSafariはキーボードを表示している間、ページ全体(レイアウトビューポート)
 * ではなく実際に見えている領域(ビジュアルビューポート)だけを動かしてスクロールする。
 * stickyはレイアウトビューポートの上端に張り付くため、見えている領域の上に隠れてしまい、
 * リボンを使うたびに上へ余計にスクロールする必要があった。見えている領域が
 * ずれている分(visualViewport.offsetTop)だけ.app-chromeを下へずらして追従させる。
 *
 * 高速スクロール時のちらつき対策(2026-10-16、Mikoto報告):
 * Safariはスクロールの描画をJavaScriptより先に進めるため、スクロール中に毎回位置を
 * 補正すると数コマ遅れ、リボンが本文と一緒に流れては戻るのを繰り返してちらついていた
 * (キーボードを出していないときも同じ症状が出ていた)。そこで、(1)キーボードを
 * 出していない間は補正せずstickyだけに任せ、(2)キーボードを出している間は
 * スクロール中のリボンを隠し、止まってから正しい位置に置き直して再表示する(Mikoto選択)。
 *
 * 再表示直後のちかちか対策(2026-10-16、Mikoto報告・iPhone実機、キーボード表示中):
 * 止まったと判断して再表示した直後にも、慣性スクロールの最後のわずかな動きや、位置の
 * 変わらないscroll/resizeイベントが届き、そのたびに隠し直していたため「現れる→消える→
 * 現れる」になっていた(推測)。(1)実際に位置・高さが変わっていないイベントは無視する、
 * (2)止まったと判断するまでの待ち時間を延ばす、(3)再表示直後のしばらくの間は、小さな
 * 動きなら隠さずにそのまま位置だけ合わせる(大きく動いたときだけ隠す)、の3点で抑える。
 *
 * 指で止めたときのちかちか対策(2026-10-16、Mikoto報告・iPhone実機、キーボード表示中の
 * 上向きスクロール): 指を画面に置いたまま止めると、その間に「止まった」と判断して再表示し、
 * 指を離した瞬間にSafariが位置を調整して動いたため、また隠し直していた(推測)。
 * 指が画面に触れている間は再表示せず、指を離してから止まったと判断するようにした。
 * ========================================================== */

(() => {
  const vv = window.visualViewport;
  const chrome = document.getElementById("app-chrome");
  if (!vv || !chrome) return;
  const SETTLE_MS = 250;      // これだけ動きがなければ止まったとみなす
  const SELECTION_SETTLE_MS = 300; // 範囲選択中は、選択範囲がこれだけ変わらなければ止まったとみなす
  const GRACE_MS = 500;       // 再表示してからこの間は、小さな動きでは隠さない
  const BIG_MOVE_PX = 24;     // 1回のイベントでこれ以上動いたら「新しいスクロール」とみなす
  let settleTimer = null;
  let shownAt = 0;
  let prev = null;
  let touching = false;       // 指が画面に触れているか

  // 見えている領域の位置・高さ。前回のイベントと比べて実際に動いたかを判定する
  const snap = () => ({ top: vv.pageTop, off: vv.offsetTop, h: vv.height });
  const movedBy = (a, b) => (a && b ? Math.max(Math.abs(a.top - b.top), Math.abs(a.off - b.off), Math.abs(a.h - b.h)) : Infinity);

  // ソフトウェアキーボードを出しているか。入力欄・本文にフォーカスがあり、かつ見えている
  // 領域が縦に縮んでいる(またはずれている)ときだけtrue。iPadの外付けキーボードのように
  // 領域が縮まない場合はstickyだけで足りるため、補正も非表示もしない。
  const isKeyboardShown = () => {
    const a = document.activeElement;
    const editing = !!a && (a.isContentEditable || a.tagName === "INPUT" || a.tagName === "TEXTAREA");
    if (!editing) return false;
    return vv.offsetTop > 0 || window.innerHeight - vv.height > 80;
  };

  const applyOffset = () => {
    const offset = isKeyboardShown() ? Math.max(0, Math.round(vv.offsetTop)) : 0;
    chrome.style.transform = offset > 0 ? `translateY(${offset}px)` : "";
  };

  const place = () => {
    applyOffset();
    if (chrome.classList.contains("is-scroll-hidden")) {
      chrome.classList.remove("is-scroll-hidden");
      shownAt = Date.now();
    }
    prev = snap();
  };

  // 本文で範囲を選択しているか
  const hasEditorSelection = () => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;
    const r = sel.getRangeAt(0);
    return el.editorBody.contains(r.startContainer) && el.editorBody.contains(r.endContainer);
  };

  // 止まったと判断したときの再表示。指が触れている間は出さず、指を離したときにやり直す。
  // ただし本文で範囲を選択しているときは、指が触れていても出す(2026-11-25、Mikoto報告・
  // 選択: 範囲を選択するとリボンが消え、出すために少しスクロールしなければならない)。
  // 範囲選択でキーボード上部のバーが切り替わると見えている領域の高さが変わって隠れるが、
  // 長押し・つまみのドラッグはiOSが引き取るため、指を離したこと(touchend)がページに
  // 届かず、触れたままと判断して出せなくなっていたと判断した(推測。実機では未確認)。
  // 選択中は、選択範囲が SELECTION_SETTLE_MS 変わらなければ止まったとみなす。
  const settle = () => {
    if (touching && !hasEditorSelection()) return;
    touching = false;
    place();
  };
  document.addEventListener("selectionchange", () => {
    if (!chrome.classList.contains("is-scroll-hidden") || !hasEditorSelection()) return;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(settle, SELECTION_SETTLE_MS);
  });

  const onMove = () => {
    if (isKeyboardShown()) {
      const now = snap();
      const delta = movedBy(now, prev);
      prev = now;
      if (delta < 1) return; // 位置も高さも変わっていないイベントは無視する
      clearTimeout(settleTimer);
      const hidden = chrome.classList.contains("is-scroll-hidden");
      if (!hidden && Date.now() - shownAt < GRACE_MS && delta < BIG_MOVE_PX) {
        // 再表示直後の慣性の名残などの小さな動き: 隠さずに位置だけ合わせる
        applyOffset();
      } else {
        // スクロール中は位置を動かさずに隠し、止まってから置き直す
        chrome.classList.add("is-scroll-hidden");
      }
      settleTimer = setTimeout(settle, SETTLE_MS);
    } else {
      clearTimeout(settleTimer);
      prev = null;
      if (chrome.style.transform || chrome.classList.contains("is-scroll-hidden")) place();
    }
  };

  vv.addEventListener("scroll", onMove);
  vv.addEventListener("resize", onMove);
  window.addEventListener("scroll", onMove, { passive: true });
  // キーボードの開閉に合わせて置き直す(開閉のアニメーションが落ち着くのを待つ)
  document.addEventListener("focusin", onMove);
  document.addEventListener("focusout", () => {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(place, SETTLE_MS);
  });
  // 指の接触を追跡する。隠している間に指を離したら、そこから改めて止まるのを待つ
  document.addEventListener("touchstart", () => { touching = true; }, { passive: true, capture: true });
  const onTouchEnd = (e) => {
    touching = e.touches.length > 0;
    if (touching || !chrome.classList.contains("is-scroll-hidden")) return;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(settle, SETTLE_MS);
  };
  document.addEventListener("touchend", onTouchEnd, { passive: true, capture: true });
  document.addEventListener("touchcancel", onTouchEnd, { passive: true, capture: true });
})();

/* ============================================================
 * 検索・一括置換バー(5.16)
 * リボンの🔍で開閉する。検索と一括置換はボタンを分けたまま扱う
 * (2026-07-27、Mikoto要望により統合しない)。
 * ========================================================== */

function updateFindBarStatus() {
  if (searchHits.length === 0) {
    el.findStatus.textContent = lastSearchFoundNone ? "一致する箇所はありません。" : "";
  } else {
    el.findStatus.textContent = `「${lastSearchTerm}」${searchHits.length}件中 ${searchHitIndex + 1}件目`;
  }
  el.btnFindPrev.disabled = searchHits.length === 0;
  el.btnFindNext.disabled = searchHits.length === 0;
}

function setFindBarOpen(open) {
  el.findBar.hidden = !open;
  el.btnFindToggle.classList.toggle("is-active", open);
  if (open) {
    el.findInput.value = lastSearchTerm;
    updateFindBarStatus();
    el.findInput.focus();
    el.findInput.select();
  } else {
    clearSearchHighlights();
  }
}

el.btnFindToggle.addEventListener("click", () => setFindBarOpen(el.findBar.hidden));
el.btnFindClose.addEventListener("click", () => setFindBarOpen(false));

function runFind() {
  const searchTerm = el.findInput.value;
  if (!searchTerm) {
    showToast("検索する文字列を入力してください。", true);
    return;
  }
  const count = highlightAllMatches(searchTerm);
  if (count === 0) {
    updateFindBarStatus();
    showToast(`「${searchTerm}」は見つかりませんでした。`);
    return;
  }
  focusSearchHit(0);
  updateFindBarStatus();
  showToast(`「${searchTerm}」が${count}件見つかりました。`);
}

el.btnFindRun.addEventListener("click", runFind);

// 入力欄でEnter(iOSのソフトキーボードの「検索」「改行」含む)でも検索できるようにする。
el.findInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    runFind();
  }
});

el.btnFindNext.addEventListener("click", () => {
  if (searchHits.length === 0) return;
  focusSearchHit(searchHitIndex + 1);
  updateFindBarStatus();
});

el.btnFindPrev.addEventListener("click", () => {
  if (searchHits.length === 0) return;
  focusSearchHit(searchHitIndex - 1);
  updateFindBarStatus();
});

// 一括置換(2026-07-24、Mikoto要望)。例: 本文中の「KPC」を一括で「{KPC}」に置換したい、など。
// 検索欄の文字列をそのまま使うため、検索した後に置換したくなっても入力し直す必要がない
// (2026-07-27、Mikoto要望)。ボタンは検索とは別のまま。
el.btnReplaceAll.addEventListener("click", () => {
  const searchTerm = el.findInput.value;
  const replaceTerm = el.replaceInput.value;
  if (!searchTerm) {
    showToast("検索する文字列を入力してください。", true);
    return;
  }
  // 検索マークが残っているとテキストノードが分割され、置換の一致判定が崩れるため
  // 先に解除する(2026-07-27)。
  clearSearchHighlights();
  pushUndoSnapshot();
  const count = findAndReplaceInEditor(searchTerm, replaceTerm);
  if (count === 0) {
    undoStack.pop();
    updateUndoButton();
    updateFindBarStatus();
    showToast("一致する文字列が見つかりませんでした。");
    return;
  }
  lastSearchFoundNone = false;
  updateFindBarStatus();
  scheduleAutoRender();
  showToast(`「${searchTerm}」を${count}件、「${replaceTerm}」に置換しました。`);
});

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/* ============================================================
 * 検索マーク(5.16)
 * 一致箇所をすべて<span class="search-hit">で囲んで色づけし、「次の一致箇所へ」で
 * 順番に巡回できるようにする(2026-07-27、Mikoto要望。当初は先頭1件を選択するだけだった)。
 *
 * このマークはあくまで一時的な表示用で、本文データの一部ではない。そのため、
 * 本文を読み書きする操作(プレビュー描画・書き出し・元に戻す・一括置換・本文の直接編集など)の
 * 前には必ずclearSearchHighlights()で取り除き、書き出したファイルやUndo履歴に
 * 混入しないようにしている。
 * ========================================================== */

let searchHits = [];
let searchHitIndex = 0;
let lastSearchTerm = "";
// 直前の検索が「0件」だったかどうか。本文を編集してマークが外れただけの状態と、
// 検索した結果1件も無かった状態を、メニューの表示で区別するために持っている。
let lastSearchFoundNone = false;
// マークを付けた時点の本文テキスト。「本文が実際に変わったか」の判定に使う
// (下のclearSearchHighlightsAfterEdit参照)。マークは<span>で包むだけなので、
// テキストとしての中身はマークの有無に影響されない。
let searchBaseText = null;

function clearSearchHighlights() {
  const marks = Array.from(el.editorBody.querySelectorAll(".search-hit"));
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    mark.remove();
    // 分割されたテキストノードを結合し直し、次回の検索・置換が正しく一致するようにする。
    parent.normalize();
  });
  searchHits = [];
  searchHitIndex = 0;
  lastSearchFoundNone = false;
  searchBaseText = null;
  updateFindBarStatus();
}

// 検索マークの解除はテキストノードを分割し直すため、DOMの書き換えをまたいで位置を
// 保つには、ノードと相対位置ではなく「本文全体を通した文字位置」に直しておく必要がある。
function rangeToOffsets(root, range) {
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const probe = document.createRange();
  probe.selectNodeContents(root);
  probe.setEnd(range.startContainer, range.startOffset);
  const start = probe.toString().length;
  probe.setEnd(range.endContainer, range.endOffset);
  return { start, end: probe.toString().length };
}

// 範囲選択(start≠end)の開始位置が段落の境目ちょうどのときは、前の段落の末尾ではなく
// 次の段落の先頭に置く(2026-11-20、Mikoto報告: コピーボタン設置→元に戻す→見出し化で、
// 戻った選択範囲の開始点が前の段落の末尾になり、空の見出しができていた)。
// カーソルだけ(start=end)のときは、従来どおり前のテキストの末尾に置く。
function offsetsToRange(root, off) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const startAtNextNode = off.end > off.start;
  let pos = 0;
  let startDone = false;
  let node;
  while ((node = walker.nextNode())) {
    const len = node.data.length;
    if (!startDone && (startAtNextNode ? pos + len > off.start : pos + len >= off.start)) {
      range.setStart(node, off.start - pos);
      startDone = true;
    }
    if (startDone && pos + len >= off.end) {
      range.setEnd(node, off.end - pos);
      return range;
    }
    pos += len;
  }
  return null;
}

// 検索マークを外したうえで、渡された範囲を新しいDOM上に貼り直して返す。
function clearSearchHighlightsKeepingRange(range) {
  if (searchHits.length === 0) return range;
  const off = range ? rangeToOffsets(el.editorBody, range) : null;
  clearSearchHighlights();
  return off ? offsetsToRange(el.editorBody, off) : null;
}

// 一致箇所をすべて<span class="search-hit">で包み、その件数を返す。
function highlightAllMatches(searchTerm) {
  clearSearchHighlights();
  lastSearchTerm = searchTerm;
  if (!searchTerm) return 0;

  const walker = document.createTreeWalker(el.editorBody, NodeFilter.SHOW_TEXT, null);
  const textNodes = [];
  let node;
  while ((node = walker.nextNode())) textNodes.push(node);

  const re = new RegExp(escapeRegExp(searchTerm), "g");
  textNodes.forEach((tn) => {
    // 検索マーク自身の中身を二重に包まないようにする。
    if (tn.parentElement && tn.parentElement.classList.contains("search-hit")) return;
    const value = tn.nodeValue;
    re.lastIndex = 0;
    const ranges = [];
    let match;
    while ((match = re.exec(value))) {
      ranges.push({ start: match.index, end: match.index + match[0].length });
    }
    if (ranges.length === 0) return;

    // 1つのテキストノード内の複数一致に対応するため、後ろから切り出していく。
    const frag = document.createDocumentFragment();
    let cursor = 0;
    ranges.forEach((r) => {
      if (r.start > cursor) frag.appendChild(document.createTextNode(value.slice(cursor, r.start)));
      const mark = document.createElement("span");
      mark.className = "search-hit";
      mark.textContent = value.slice(r.start, r.end);
      frag.appendChild(mark);
      cursor = r.end;
    });
    if (cursor < value.length) frag.appendChild(document.createTextNode(value.slice(cursor)));
    tn.parentNode.replaceChild(frag, tn);
  });

  searchHits = Array.from(el.editorBody.querySelectorAll(".search-hit"));
  searchHitIndex = 0;
  lastSearchFoundNone = searchHits.length === 0;
  searchBaseText = el.editorBody.textContent;
  return searchHits.length;
}

// 指定した順番の一致箇所へスクロールし、そこだけ強調表示にする。
function focusSearchHit(index) {
  if (searchHits.length === 0) return;
  searchHitIndex = ((index % searchHits.length) + searchHits.length) % searchHits.length;
  searchHits.forEach((hit, i) => {
    hit.classList.toggle("search-hit--current", i === searchHitIndex);
  });
  searchHits[searchHitIndex].scrollIntoView({ behavior: "smooth", block: "center" });
}

// 本文中のテキストノードを走査し、単純な文字列一致で一括置換する。
// タグをまたいで分割された文字列(例: 太字装飾の途中で途切れている場合)は
// テキストノード単位でしか見ないため検出できない(既知の制約)。
function findAndReplaceInEditor(searchTerm, replaceTerm) {
  const walker = document.createTreeWalker(el.editorBody, NodeFilter.SHOW_TEXT, null);
  const re = new RegExp(escapeRegExp(searchTerm), "g");
  const textNodes = [];
  let node;
  while ((node = walker.nextNode())) textNodes.push(node);

  let count = 0;
  textNodes.forEach((tn) => {
    const matches = tn.nodeValue.match(re);
    if (matches) {
      count += matches.length;
      tn.nodeValue = tn.nodeValue.replace(re, replaceTerm);
    }
  });
  return count;
}

/* ============================================================
 * 本文選択 → 編集用リボン(5.3)
 * 以前は選択範囲に追従する浮動ミニツールバーだったが、iPhone/iPad実機で
 * OS標準のコピー&ペーストポップアップと重なってタップできなくなる不具合が
 * 判明したため(2026-07-25、Mikoto報告)、画面上部に常時ドッキングする
 * リボン形式に変更した。選択範囲の捕捉方式(mousedown+preventDefault、
 * selectionchangeでの常時バックアップ)自体はiOS Safari実機検証で確認済みの
 * ものをそのまま踏襲し、位置計算だけをやめて、ボタンの有効/無効切り替えに用途を変える。
 * ========================================================== */

let savedRange = null;
// リボンのボタンを押した瞬間に控える選択範囲(capturePressedRange参照)
let pressedRange = null;
let pressedAt = 0;
let pressedRangeTimer = null;
const PRESSED_RANGE_TTL_MS = 3000; // 押してからclickまでに、これより長くかかったものは使わない

const ribbonActionBtns = Array.from(el.miniToolbar.querySelectorAll("button[data-action]"));

document.addEventListener("selectionchange", () => {
  scheduleCaretSettleCheck();
  captureCurrentSelectionIfAny();
  updateRibbonActionButtons();
  updateSplitCopyButton();
});

// コピー範囲の分割ボタン(5.12)は、コピー範囲の中にカーソルがある(文字を選択していない)
// ときだけ押せるようにする(2026-09-28、Mikoto要望)。範囲選択中に押すと
// splitCopyWrapAtCaretが選択中の文字を消してしまうため、範囲選択中も押せない。
let splitCopyEnabled = null;
function updateSplitCopyButton() {
  let enabled = false;
  const sel = window.getSelection();
  if (state.mode === "edit" && sel && sel.rangeCount > 0 && sel.isCollapsed) {
    const node = sel.getRangeAt(0).startContainer;
    enabled = el.editorBody.contains(node)
      && !!findAncestorMark(node, (n) => n.classList && n.classList.contains("cp-target"));
  }
  if (enabled === splitCopyEnabled) return;
  splitCopyEnabled = enabled;
  el.btnSplitCopy.disabled = !enabled;
}

function captureCurrentSelectionIfAny() {
  if (state.mode !== "edit") return;
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
    const range = sel.getRangeAt(0);
    // 開始点(anchorNode)だけでなく終了点もeditorBody内にあることを確認する。
    // 本文の外(書き出しバーなど)まではみ出した選択は対象外にする。
    if (el.editorBody.contains(range.startContainer) && el.editorBody.contains(range.endContainer)) {
      savedRange = range.cloneRange();
      return;
    }
  }
  savedRange = null;
}

// リボンは編集モード中は常時表示し、選択範囲の有無でボタンの有効/無効だけを切り替える。
// selectionchangeは指で範囲を伸縮している間ずっと連続して発火するため、状態が
// 変わっていないときは何も書き込まない(iOSで選択操作が重くならないようにするため。
// 2026-08-01)。
let ribbonActionsEnabled = null;
function updateRibbonActionButtons() {
  // ボタンを押している途中(pressedRangeを控えた直後)に選択が解除されても、無効にしない。
  // 無効にするとclickが発火せず、控えた範囲を使えないため(2026-12-10、capturePressedRange参照)。
  const pressing = !!pressedRange && Date.now() - pressedAt < PRESSED_RANGE_TTL_MS;
  const enabled = state.mode === "edit" && (!!savedRange || pressing);
  if (enabled === ribbonActionsEnabled) return;
  ribbonActionsEnabled = enabled;
  ribbonActionBtns.forEach((btn) => { btn.disabled = !enabled; });
}

function updateRibbonVisibility() {
  el.miniToolbar.hidden = state.mode !== "edit";
  // 検索・置換は編集モード専用のため、プレビューに切り替えたら閉じる(2026-07-27)。
  if (state.mode !== "edit" && !el.findBar.hidden) setFindBarOpen(false);
  savedRange = null;
  updateRibbonActionButtons();
  updateSplitCopyButton();
  updateUndoButton();
}

// 貼り付けは常にプレーンテキストとして扱う(2026-07-27のセキュリティ点検にもとづく対策)。
// contenteditableの既定では書式付き(HTML)で貼り付くため、悪意あるWebページからコピーした
// 場合にイベントハンドラ属性などが本文に混入し、書き出しファイルにまで残る可能性がある。
// シナリオ本文の整形が目的で書式ごと貼り付ける必要もないため、テキストだけを挿入する。
el.editorBody.addEventListener("paste", (e) => {
  e.preventDefault();
  const text = (e.clipboardData || window.clipboardData).getData("text/plain");
  if (!text) return;
  pushUndoSnapshot();

  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  range.deleteContents();

  // 5.20の規則で構造に起こしてから挿入する。読み込み・コピーと同じ解釈になるため、
  // 本文をコピーして貼り直しても段落と詰まった改行がそのまま再現される。
  // 組み立てにはサニタイズ済みのテキストしか使っていないが、経路を揃える意味で
  // 読み込みと同じsanitizeLoadedBodyHtmlを通してから挿入する。
  const holder = document.createElement("div");
  holder.innerHTML = sanitizeLoadedBodyHtml(plainTextToStructureHtml(text));
  const blocks = Array.from(holder.children).filter((n) => n.tagName === "P" || n.tagName === "DIV");
  if (blocks.length === 0) return;

  const block = closestBlock(range.startContainer);
  if (!block || block === el.editorBody) {
    // 段落の外に落ちた場合は、そのまま段落として並べる
    const frag = document.createDocumentFragment();
    blocks.forEach((b) => frag.appendChild(b));
    range.insertNode(frag);
  } else {
    // 1段落分だけなら、その中身をカーソル位置に流し込んで段落は増やさない
    const first = blocks.shift();
    const inlineFrag = document.createDocumentFragment();
    while (first.firstChild) inlineFrag.appendChild(first.firstChild);
    const lastInserted = inlineFrag.lastChild;
    range.insertNode(inlineFrag);

    // 2段落目以降は、カーソルのあった段落の後ろに新しい段落として続ける
    let anchor = block;
    blocks.forEach((b) => {
      anchor.parentNode.insertBefore(b, anchor.nextSibling);
      anchor = b;
    });

    const caret = document.createRange();
    const tailNode = blocks.length > 0 ? blocks[blocks.length - 1] : lastInserted;
    if (tailNode) {
      caret.setStartAfter(blocks.length > 0 ? tailNode.lastChild || tailNode : tailNode);
      caret.collapse(true);
      sel.removeAllRanges();
      sel.addRange(caret);
    }
  }

  normalizeEditorStructure();
  scheduleAutoRender();
});

// 本文内でのコピー・切り取り(2026-08-01、Mikoto報告への対応。2026-08-13に5.20の
// 規則へ合わせて改行の扱いを変更)。
//
// ブラウザ既定のプレーンテキスト化では、段落の区切りも詰まった改行も区別されずに
// 書き出されてしまう。5.20の規則(空行=段落の区切り、改行1つ=詰まった改行)に沿って
// 自分で組み立てることで、コピーして貼り付けたときに元の構造がそのまま再現される。
function selectionToPlainText(range) {
  const holder = document.createElement("div");
  holder.appendChild(range.cloneContents());
  return structureToPlainText(holder);
}

function writeSelectionAsPlainText(e) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!el.editorBody.contains(range.commonAncestorContainer)) return null;
  if (!e.clipboardData) return null;
  e.clipboardData.setData("text/plain", selectionToPlainText(range));
  e.preventDefault();
  return range;
}

el.editorBody.addEventListener("copy", writeSelectionAsPlainText);

el.editorBody.addEventListener("cut", (e) => {
  if (!writeSelectionAsPlainText(e)) return;
  // 既定の切り取りを止めた分、削除は自前で行う。段落構造の扱いはブラウザに任せる。
  pushUndoSnapshot();
  document.execCommand("delete");
  scheduleAutoRender();
});

// 検索マークを外すタイミング(2026-08-01に見直し)。
//
// 以前はmousedown/touchstart/keydownで外していたが、これはタップの最中に本文のDOMを
// 作り替えることになる。iOSはtouchstartで当てた位置をもとに指を離した時点でカーソルを
// 置くため、その間にテキストノードが消えると、タップした場所と違う位置にカーソルが
// 飛んだり、意図しない範囲が選択されたりする(2026-08-01、Mikoto報告。実測では
// touchstart1回につき本文へ14件のDOM変更が発生していた)。
//
// そこで、タップ中には一切DOMを触らないようにし、外すのは
//   (1) 実際に文字が入力されたあと(inputイベント。カーソルは文字位置で復元する)
//   (2) リボンのボタンで見出し化・装飾を適用する直前(範囲は文字位置で貼り直す)
// の2箇所だけにした。読む・カーソルを合わせるだけの操作ではマークは消えない。
function clearSearchHighlightsAfterEdit() {
  if (searchHits.length === 0) return;
  // iOSでは、本文をタップしただけでもinput・compositionendが飛んでくることがある
  // (2026-08-01、Mikoto実機報告。カーソルを合わせただけでマークが消えていた)。
  // 本文のテキストが実際に変わっていなければ、編集ではないのでマークは外さない。
  if (searchBaseText !== null && el.editorBody.textContent === searchBaseText) return;
  const sel = window.getSelection();
  const current = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
  const restored = clearSearchHighlightsKeepingRange(current);
  if (restored && sel) {
    sel.removeAllRanges();
    sel.addRange(restored);
  }
}

el.editorBody.addEventListener("input", (e) => {
  // 日本語入力の変換中にDOMを作り替えると変換が壊れるため、確定するまで待つ。
  if (e.isComposing) return;
  clearSearchHighlightsAfterEdit();
  stripEditingArtifactsKeepingCaret();
  repairCopyRanges();
});
el.editorBody.addEventListener("compositionend", () => {
  clearSearchHighlightsAfterEdit();
  stripEditingArtifactsKeepingCaret();
  repairCopyRanges();
});

// リボンのボタンを押した瞬間の選択範囲を、selectionchangeとは別に控えておく
// (2026-12-10、Mikoto報告: iPhoneでトリプルタップで選択→コピペボタン設置を押しても
// 何も起きず、選択範囲も消えることが、それなりの頻度である)。
//
// iPhone/iPadのSafariは、指を離してから(touchend)mousedown・clickを順に送る。
// ボタンのタップでSafariが本文の選択を解除すると、そのselectionchangeが
// mousedown・clickより先に届くことがあり、そのときsavedRangeはnullに上書きされる。
// さらに以前はmousedownでもcaptureCurrentSelectionIfAnyを呼んでいたため、
// mousedownの時点で選択が消えていると、控えていた範囲もnullで消していた。
// 結果として、clickのapplyMarkToSelectionは何もせずに終わり、画面には
// 「押しても反応せず、選択範囲も消えた」ように見えていた(Chromeではタップで選択が
// 解除されないため再現しない。iPhoneでの経過は実機で確認できていないため推測です)。
// 2026-07-23のプロトタイプでは「mousedown/touchstartの時点で保存」としていたが、
// リボン化の際にtouchstartでの保存が無くなっていた。
//
// そこで、指が触れた時点(touchstart。Safariがまだ選択を解除していない)と
// mousedownの時点で、本文に範囲選択があればpressedRangeに控える。選択が無ければ
// selectionchangeで控えたsavedRangeを引き継ぎ、nullでは上書きしない。clickでは
// pressedRangeを優先して使う。pressedRangeはselectionchangeでは消さない。
function liveEditorSelectionRange() {
  if (state.mode !== "edit") return null;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!el.editorBody.contains(range.startContainer) || !el.editorBody.contains(range.endContainer)) return null;
  return range.cloneRange();
}

function capturePressedRange() {
  const live = liveEditorSelectionRange();
  // 同じタップのtouchstartで控えた範囲があれば、mousedownで選択が消えていても残す
  if (!live && pressedRange && Date.now() - pressedAt < PRESSED_RANGE_TTL_MS) return;
  const range = live || (savedRange ? savedRange.cloneRange() : null);
  pressedRange = range;
  pressedAt = range ? Date.now() : 0;
  if (live) savedRange = live.cloneRange();
  // clickが来ないまま(指をずらしてやめた等)期限が過ぎたら、ボタンの有効/無効を選択範囲に戻す
  clearTimeout(pressedRangeTimer);
  if (range) pressedRangeTimer = setTimeout(updateRibbonActionButtons, PRESSED_RANGE_TTL_MS + 50);
}

el.miniToolbar.querySelectorAll("button[data-action]").forEach((btn) => {
  btn.addEventListener("touchstart", () => { capturePressedRange(); }, { passive: true });
  btn.addEventListener("mousedown", (e) => {
    if (e.cancelable) e.preventDefault();
    capturePressedRange();
  });
  btn.addEventListener("click", () => {
    if (pressedRange && Date.now() - pressedAt < PRESSED_RANGE_TTL_MS
        && el.editorBody.contains(pressedRange.startContainer)
        && el.editorBody.contains(pressedRange.endContainer)) {
      savedRange = pressedRange;
    }
    pressedRange = null;
    pressedAt = 0;
    applyMarkToSelection(btn.dataset.action);
  });
});

/* ============================================================
 * リボンのすぐ上(ヘッダーの下端)へのタップを、真下のリボンのボタンへ寄せる
 * (2026-12-11、Mikoto報告・iPhone実機の診断ログで原因を特定)
 *
 * iPhoneでトリプルタップ選択→コピペボタン設置が反応せず、選択範囲も消えることがある
 * 不具合。診断ログ(TRPGツール開発スペシャリスト/診断ログ/)では、失敗したタップは
 * ボタンの上端(リボンの上端+6px)より数px上、ヘッダーの下端に触れていた。ヘッダーの
 * 背景はボタンではないため、Safariが近くのボタンにクリックを寄せる補正をかけ、
 * clickが「編集」ボタンに送られていた(補正の仕組みは推測です)。編集中に「編集」を
 * 押しても何も起きず、ヘッダーへのタップで選択範囲も消えるため、「反応しない」ように
 * 見えていた。見た目の位置と当たり判定のずれは無かった。
 *
 * そこで、編集モードで、ヘッダーのボタン以外の部分のうちリボンの上端から
 * NEAR_RIBBON_PX以内に触れ、その真下(横位置が重なる位置)にリボンのボタンがあれば、
 * そのボタンを押したものとして扱う。指が触れた時点で選択範囲を控え(capturePressedRange)、
 * 指を離したときにtouchendのpreventDefaultでSafariのmousedown・click(「編集」への
 * 補正を含む)を止めてから、ボタンのclickを呼ぶ。指を動かした(スクロール等)ときは
 * 何もしない。ヘッダーのボタン(編集・プレビュー・メニュー)自体に触れたタップは対象外。
 * ========================================================== */
(() => {
  const chromeEl = document.getElementById("app-chrome");
  const headerEl = chromeEl ? chromeEl.querySelector(".app-header") : null;
  if (!chromeEl || !headerEl) return;
  const NEAR_RIBBON_PX = 12;  // リボンの上端からこの範囲のヘッダーへのタップを寄せる
  const MOVE_TOLERANCE_PX = 10; // これ以上指が動いたらタップではないとみなす
  let nearTap = null;

  // 座標(x)の真下にあるリボンのボタン(data-actionのもの)を探す
  const ribbonButtonBelow = (x) => {
    const bar = el.miniToolbar.getBoundingClientRect();
    if (x < bar.left || x > bar.right) return null;
    return ribbonActionBtns.find((btn) => {
      const r = btn.getBoundingClientRect();
      return r.width > 0 && x >= r.left && x <= r.right;
    }) || null;
  };

  document.addEventListener("touchstart", (e) => {
    nearTap = null;
    if (state.mode !== "edit" || el.miniToolbar.hidden || e.touches.length !== 1) return;
    if (chromeEl.classList.contains("is-scroll-hidden")) return;
    const target = e.target;
    if (!target || !target.closest || !headerEl.contains(target) || target.closest("button")) return;
    const t = e.touches[0];
    const ribbonTop = el.miniToolbar.getBoundingClientRect().top;
    if (t.clientY < ribbonTop - NEAR_RIBBON_PX || t.clientY >= ribbonTop) return;
    const btn = ribbonButtonBelow(t.clientX);
    if (!btn) return;
    nearTap = { btn, id: t.identifier, x: t.clientX, y: t.clientY };
    capturePressedRange();
    updateRibbonActionButtons();
  }, { capture: true, passive: true });

  document.addEventListener("touchmove", (e) => {
    if (!nearTap) return;
    const t = Array.from(e.touches).find((tt) => tt.identifier === nearTap.id);
    if (!t || Math.abs(t.clientX - nearTap.x) > MOVE_TOLERANCE_PX || Math.abs(t.clientY - nearTap.y) > MOVE_TOLERANCE_PX) {
      nearTap = null;
    }
  }, { capture: true, passive: true });

  document.addEventListener("touchcancel", () => { nearTap = null; }, { capture: true, passive: true });

  document.addEventListener("touchend", (e) => {
    if (!nearTap) return;
    const tap = nearTap;
    nearTap = null;
    const t = Array.from(e.changedTouches).find((tt) => tt.identifier === tap.id);
    if (!t || Math.abs(t.clientX - tap.x) > MOVE_TOLERANCE_PX || Math.abs(t.clientY - tap.y) > MOVE_TOLERANCE_PX) return;
    // Safariが送るmousedown・click(「編集」ボタンへの補正を含む)を止める
    if (e.cancelable) e.preventDefault();
    if (tap.btn.disabled) return;
    tap.btn.click(); // ボタンのclickの処理(控えた範囲pressedRangeを使う)をそのまま通す
  }, { capture: true, passive: false });
})();

/* ============================================================
 * 診断表示(実機での不具合調査用。URLに ?debug=1 を付けたときだけ動く)
 *
 * 2026-12-11、iPhoneでトリプルタップ選択→コピペボタン設置が反応しない不具合の
 * 調査用に作った(原因はリボンのすぐ上へのタップがヘッダーに外れることで、
 * 「リボンのすぐ上へのタップを寄せる」処理で解決)。PCでは再現できない実機の不具合を
 * 調べるため、今後のバグ検証用に残す(2026-12-11、Mikoto判断)。
 *
 * ?debug=1 を付けて開いたときだけ、リボンの下にイベントの記録(タップ・クリック・
 * 選択の変化・座標と位置関係・リボンのずらし量・ボタン処理の実行)を表示し、
 * 「ログをコピー」で全記録(最大300行+UA)をコピーできる。
 * 通常の利用(?debug=1なし)では何もしない。取扱説明書には載せていない(開発者向け)。
 * ========================================================== */
(() => {
  if (!/[?&]debug=1\b/.test(location.search)) return;
  const chrome = document.getElementById("app-chrome");
  if (!chrome) return;

  const panel = document.createElement("div");
  panel.style.cssText = "position:relative;background:#111;color:#9f9;font:11px/1.35 monospace;"
    + "padding:4px 6px;white-space:pre-wrap;word-break:break-all;pointer-events:none;";
  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.textContent = "ログをコピー";
  copyBtn.style.cssText = "position:absolute;right:4px;top:4px;font-size:11px;pointer-events:auto;";
  const logBox = document.createElement("div");
  logBox.style.cssText = "max-height:14em;overflow:hidden;margin-right:76px;";
  panel.appendChild(copyBtn);
  panel.appendChild(logBox);
  chrome.appendChild(panel);

  const lines = [];
  const all = [];
  let last = 0;
  const log = (msg) => {
    const now = performance.now();
    const gap = last ? Math.round(now - last) : 0;
    last = now;
    const line = `+${gap}ms ${msg}`;
    all.push(line);
    if (all.length > 300) all.shift();
    lines.push(line);
    if (lines.length > 8) lines.shift();
    logBox.textContent = lines.join("\n");
    logBox.scrollTop = logBox.scrollHeight; // 長い行で溢れたときも最新の行が見えるように
  };
  copyBtn.addEventListener("click", () => {
    const text = `UA: ${navigator.userAgent}\n` + all.join("\n");
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => log("(ログをコピーしました)"), () => log("(コピー失敗)"));
  });

  const selInfo = () => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return "選択なし";
    if (sel.isCollapsed) return "カーソル";
    const r = sel.getRangeAt(0);
    const inBody = el.editorBody.contains(r.startContainer) && el.editorBody.contains(r.endContainer);
    return `${inBody ? "本文" : "本文外"}${sel.toString().length}字`;
  };
  const state_ = () => {
    const vv = window.visualViewport;
    const kb = vv ? (window.innerHeight - vv.height > 80 ? "KB" : "-") : "?";
    return `[${selInfo()} saved:${savedRange ? "有" : "無"} pressed:${pressedRange ? "有" : "無"}`
      + `${chrome.classList.contains("is-scroll-hidden") ? " 隠" : ""} ${kb}]`;
  };
  const targetInfo = (t) => {
    if (!t || !t.closest) return "?";
    const btn = t.closest("button");
    if (btn && btn.dataset.action) return `ボタン${btn.dataset.action}${btn.disabled ? "(無効)" : ""}`;
    if (btn) return `ボタン「${(btn.getAttribute("aria-label") || btn.textContent || "").trim().slice(0, 8)}」`;
    if (el.editorBody.contains(t)) return "本文";
    return t.tagName ? t.tagName.toLowerCase() + (t.id ? "#" + t.id : "") : "?";
  };

  // 位置の記録(2026-12-11追加): 失敗した1回で、タップがリボンではなくヘッダーに
  // 届いていたため、見た目の位置と当たり判定の位置がずれていないかを確かめる。
  // 座標はすべてclientX/Y基準(レイアウトビューポート)。
  // 指/マウスの座標・その座標にある要素(elementFromPoint)・ヘッダー/リボン/
  // .app-chromeの上端下端・visualViewportのずれ・.app-chromeのtransformを記録する。
  const header = chrome.querySelector(".app-header") || chrome.querySelector("header");
  const ribbon = el.miniToolbar;
  const r0 = (n) => Math.round(n);
  const rectStr = (node) => {
    if (!node) return "-";
    const r = node.getBoundingClientRect();
    return `${r0(r.top)}〜${r0(r.bottom)}`;
  };
  const geom = () => {
    const vv = window.visualViewport;
    const vvs = vv ? `vv(off${r0(vv.offsetTop)} page${r0(vv.pageTop)} h${r0(vv.height)})` : "vv?";
    return `ヘッダー${rectStr(header)} リボン${rectStr(ribbon)} chrome${rectStr(chrome)}`
      + ` ${vvs} scrollY${r0(window.scrollY)} innerH${window.innerHeight} tf:${chrome.style.transform || "なし"}`;
  };
  const pointOf = (e) => {
    const t = (e.changedTouches && e.changedTouches[0]) || (e.touches && e.touches[0]);
    const p = t || e;
    if (typeof p.clientX !== "number") return null;
    return { x: p.clientX, y: p.clientY };
  };

  ["touchstart", "touchend", "touchcancel", "mousedown", "mouseup", "click"].forEach((type) => {
    document.addEventListener(type, (e) => {
      if (e.target === copyBtn) return;
      let extra = "";
      const p = pointOf(e);
      if (p) {
        const hit = document.elementFromPoint(p.x, p.y);
        extra = ` @(${r0(p.x)},${r0(p.y)}) 点の要素:${targetInfo(hit)}`;
        // 位置関係は指が触れたとき・mousedownのときだけ記録する(記録が長くなりすぎないように)
        if (type === "touchstart" || type === "mousedown") extra += ` {${geom()}}`;
      }
      log(`${type} ${targetInfo(e.target)}${extra} ${state_()}`);
    }, { capture: true, passive: true });
  });

  // .app-chromeのずらし量(transform)と非表示の切り替えを記録する
  let lastTf = null;
  new MutationObserver(() => {
    const tf = `${chrome.style.transform || "なし"}${chrome.classList.contains("is-scroll-hidden") ? " 隠" : ""}`;
    if (tf === lastTf) return;
    lastTf = tf;
    const vv = window.visualViewport;
    log(`chrome位置変更 tf:${tf}${vv ? ` vv.off${r0(vv.offsetTop)}` : ""}`);
  }).observe(chrome, { attributes: true, attributeFilter: ["style", "class"] });

  let lastSel = "";
  document.addEventListener("selectionchange", () => {
    const s = selInfo();
    if (s === lastSel) return;
    lastSel = s;
    log(`選択変化 → ${s}`);
  });

  const origApply = applyMarkToSelection;
  applyMarkToSelection = function (type) {
    log(`実行 ${type} saved:${savedRange ? "有" : "無"}`);
    return origApply.apply(this, arguments);
  };
  log("診断表示オン");
})();

/* ============================================================
 * 元に戻す(Undo、2026-07-25、Mikoto要望)
 * 本文(editorBody)のHTMLとNPC一覧(state.npcs)をまとめてスナップショットし、
 * 直前の状態に戻す。ネイティブのUndo(Ctrl+Z等)はDOM操作(見出し化・NPC追加等)を
 * 追跡できないため、操作の起点ごとに明示的にスナップショットを取る方式にした。
 * ========================================================== */

//
// 文字入力も履歴に入れる(2026-11-20、Mikoto報告: 元に戻すで戻りすぎることがある)。
// 以前は段落操作・リボン操作などの起点でだけ記録し、ふつうの文字入力・文字の削除は
// 記録していなかった。そのため「Enter→文章を入力」のあとに元に戻すと、Enterの直前まで
// 戻り、入力した文章もまとめて消えていた。文字入力は、ひと続きの入力を1回分として
// 記録する(区切り: 入力と削除の切り替わり、2秒以上の間、カーソルの移動、他の操作)。
// あわせて、元に戻したときは記録時点のカーソル位置に戻す。

const UNDO_STACK_LIMIT = 50;
let undoStack = [];
let typingUndoGroup = null;   // 続けて入力中の文字入力の種類("insert"/"delete")。nullなら区切り
let lastTypingAt = 0;
let lastEditInputAt = 0;
const TYPING_GROUP_PAUSE_MS = 2000;

// 履歴に記録する本文のHTML。検索マークは表示用の一時的なものなので混入させない。
function editorHtmlForUndo() {
  if (!el.editorBody.querySelector(".search-hit")) return el.editorBody.innerHTML;
  const clone = el.editorBody.cloneNode(true);
  clone.querySelectorAll(".search-hit").forEach((m) => m.replaceWith(...m.childNodes));
  return clone.innerHTML;
}

function currentCaretOffsetsForUndo() {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  return rangeToOffsets(el.editorBody, sel.getRangeAt(0));
}

function pushUndoEntry() {
  undoStack.push({
    html: editorHtmlForUndo(),
    npcs: JSON.parse(JSON.stringify(state.npcs)),
    caret: currentCaretOffsetsForUndo(),
  });
  if (undoStack.length > UNDO_STACK_LIMIT) undoStack.shift();
  updateUndoButton();
}

function pushUndoSnapshot() {
  // 検索マークは表示用の一時的なものなので、履歴に混入させない(2026-07-27)。
  clearSearchHighlights();
  pushUndoEntry();
  typingUndoGroup = null; // 段落操作などの後の文字入力は、新しい1回分として記録する
}

// 文字入力の直前に呼ぶ。ひと続きの入力の最初の1文字のときだけ記録する。
// 入力の途中なので本文のDOMには触れない(検索マークもcloneした側で外す)。
function noteTypingForUndo(kind) {
  const now = Date.now();
  if (typingUndoGroup !== kind || now - lastTypingAt > TYPING_GROUP_PAUSE_MS) {
    pushUndoEntry();
    typingUndoGroup = kind;
  }
  lastTypingAt = now;
}

const TYPING_INPUT_KINDS = {
  insertText: "insert",
  insertReplacementText: "insert",
  insertFromDrop: "insert",
  deleteContentBackward: "delete",
  deleteContentForward: "delete",
  deleteWordBackward: "delete",
  deleteWordForward: "delete",
  deleteSoftLineBackward: "delete",
  deleteSoftLineForward: "delete",
  deleteHardLineBackward: "delete",
  deleteHardLineForward: "delete",
  deleteByCut: "delete",
};

function updateUndoButton() {
  el.btnUndo.disabled = undoStack.length === 0;
}

function performUndo() {
  const snapshot = undoStack.pop();
  if (!snapshot) {
    showToast("これ以上元に戻せません。");
    return;
  }
  el.editorBody.innerHTML = snapshot.html;
  state.npcs = snapshot.npcs;
  searchHits = [];
  searchHitIndex = 0;
  typingUndoGroup = null;
  // 記録した時点のカーソル位置に戻す(どこが戻ったか分かるように)。
  // 位置が取れない場合は以前と同じくカーソルを外す。
  const caret = snapshot.caret ? offsetsToRange(el.editorBody, snapshot.caret) : null;
  const sel = window.getSelection();
  sel.removeAllRanges();
  if (caret && state.mode === "edit") sel.addRange(caret);
  savedRange = null;
  updateRibbonActionButtons();
  updateSplitCopyButton();
  updateUndoButton();
  syncAllHeadingIndents();
  scheduleAutoRender();
  renderSidebarBody();
  showToast("元に戻しました。");
}

el.btnUndo.addEventListener("click", performUndo);

// 日本語入力などの変換の始まりも文字入力として記録する(変換中のbeforeinputは取り消せず、
// 1文字ごとに記録すると細かくなりすぎるため、変換の開始時点で1回だけ判定する)。
el.editorBody.addEventListener("compositionstart", () => noteTypingForUndo("insert"));

// カーソルを動かしたら、次の文字入力は新しい1回分として記録する。入力そのものに伴う
// selectionchangeと区別するため、直前の入力から少し時間が空いたものだけを数える。
document.addEventListener("selectionchange", () => {
  if (Date.now() - lastEditInputAt > 150) typingUndoGroup = null;
});
el.editorBody.addEventListener("input", () => { lastEditInputAt = Date.now(); });

/* ============================================================
 * 見出し・文字装飾・コピペボタン設置の適用(5.4・5.6・5.12)
 * ========================================================== */

const DECORATION_TAGS = { bold: "STRONG", italic: "EM", underline: "U" };

// 選択範囲の中に、指定した条件に一致する既存のマーク(見出し・装飾・コピペボタン)が
// あればそれを返す(見つからなければnull)。同じ範囲を選び直して同じボタンを押すと
// 解除できるようにするための判定(5.4・5.6・5.12、2026-07-24、Mikoto要望)。
function findAncestorMark(node, matchFn) {
  let n = node.nodeType === 1 ? node : node.parentElement;
  while (n && n !== el.editorBody) {
    if (matchFn(n)) return n;
    n = n.parentElement;
  }
  return null;
}

// 解除対象のマークを探す。基本は上記の「祖先を辿る」判定だが、それだけでは
// トリプルクリック等で段落全体を選んだ場合に解除できなかった(2026-07-27、修正)。
// このとき選択範囲の境界は<p>自身になり、マークは<p>の「子孫」にあるため、
// 祖先を辿るだけでは見つからず、解除されずに同じマークが二重に入れ子で
// 作られてしまっていた(見出しの二重登録・装飾の二重適用の原因)。
//
// そこで、祖先に見つからない場合に限り「選択範囲がマーク要素をまるごと
// 覆っているか」も判定する。部分的に重なっているだけの選択(装飾の途中から
// 外にはみ出した選択など)では解除しないよう、完全に覆っている場合だけ対象とする。
function findMarkToToggle(range, lookupNode, matchFn) {
  const ancestor = findAncestorMark(lookupNode, matchFn);
  if (ancestor) return ancestor;

  const container = range.commonAncestorContainer;
  if (container.nodeType !== 1) return null;

  const covered = Array.from(container.children).filter((child) => {
    if (!matchFn(child)) return false;
    const childRange = document.createRange();
    childRange.selectNodeContents(child);
    const startsAtOrBefore = range.compareBoundaryPoints(Range.START_TO_START, childRange) <= 0;
    const endsAtOrAfter = range.compareBoundaryPoints(Range.END_TO_END, childRange) >= 0;
    return startsAtOrBefore && endsAtOrAfter;
  });
  return covered.length === 1 ? covered[0] : null;
}

// 見出しの「ラベル文字」を取り出す。見出しにした段落にコピペボタンが設置されていると、
// 素のtextContentにはボタンのラベル(「📋コピー」)まで含まれてしまい、アウトライン・
// 目次・書き出しの見出し名に混入していた(2026-07-27、修正)。さらにアウトラインの
// 名前欄はその文字列を初期値にしていたため、名前を編集しなくてもフォーカスを外すだけで
// ボタンが「📋コピー」という文字に化けて壊れていた。
function headingLabelText(markEl) {
  if (!markEl) return "";
  const clone = markEl.cloneNode(true);
  clone.querySelectorAll(".cp-btn").forEach((btn) => btn.remove());
  // 見出しの中に詰まった改行(<br>)があっても、一覧では1行で見せる(5.20)。
  clone.querySelectorAll("br").forEach((br) => br.replaceWith(document.createTextNode(" ")));
  return (clone.textContent || "").replace(/\s+/g, " ").trim();
}

// 見出しのラベル文字だけを書き換える(コピペボタンは壊さずに残す)。
// ボタンはコピー範囲(.cp-target)の外側にあるため、ラベルの実体である
// .cp-target(なければ見出しマーク自身)のテキストだけを差し替える。
function setHeadingLabelText(markEl, text) {
  const container = markEl.querySelector(".cp-target") || markEl;
  container.textContent = text;
}

// マーク要素を、その中身(子ノード)だけ残して取り除く(見出し解除・装飾解除・
// コピペボタン解除で共通に使う)。
function unwrapMarkElement(markEl) {
  const parent = markEl.parentNode;
  while (markEl.firstChild) parent.insertBefore(markEl.firstChild, markEl);
  markEl.remove();
}

function removeCopyButtonMark(wrapperEl) {
  const target = wrapperEl.querySelector(".cp-target");
  const parent = wrapperEl.parentNode;
  if (target) {
    while (target.firstChild) parent.insertBefore(target.firstChild, wrapperEl);
  }
  wrapperEl.remove();
}

function applyMarkToSelection(type) {
  if (!savedRange) return;
  let range = savedRange;
  savedRange = null;
  // 検索マークが残っているとテキストノードが分割されたままで、見出し化や装飾が
  // 中途半端に適用される。ここで外し、範囲は文字位置で貼り直す。
  range = clearSearchHighlightsKeepingRange(range);
  if (!range || !el.editorBody.contains(range.commonAncestorContainer)) { updateRibbonActionButtons(); return; }

  try {
    if (type === "heading") {
      const existing = findMarkToToggle(range, range.commonAncestorContainer, (n) => n.classList && n.classList.contains("h-mark"));
      pushUndoSnapshot();
      if (existing) {
        unwrapMarkElement(existing);
        syncAllHeadingIndents();
      } else {
        applyHeadingMark(range);
      }
    } else if (type === "copybtn") {
      // 複数段落にまたがる範囲の場合、段落ごとに個別の.cp-wrapが作られるため
      // (applyCopyButtonMark参照)、判定はcommonAncestorContainerではなく
      // 範囲の開始位置(startContainer)から見る(2026-07-25、Mikoto報告・修正)。
      // 両端の改行・段落の区切りは先に外す(trimCopyRangeEdges参照)。
      range = trimCopyRangeEdges(range);
      const existing = findMarkToToggle(range, range.startContainer, (n) => n.classList && n.classList.contains("cp-wrap"));
      pushUndoSnapshot();
      if (existing) {
        removeCopyButtonMark(existing);
      } else {
        applyCopyButtonMark(range);
      }
    } else if (type === "npc") {
      pushUndoSnapshot();
      createNpcFromRange(range);
    } else if (type === "link") {
      openLinkPicker(range);
    } else {
      const tagName = DECORATION_TAGS[type];
      const existing = findMarkToToggle(range, range.commonAncestorContainer, (n) => n.tagName === tagName);
      pushUndoSnapshot();
      if (existing) {
        unwrapMarkElement(existing);
      } else {
        applyDecorationMark(range, type);
      }
    }
  } catch (e) {
    // 段落をまたいだ選択などで失敗した場合は何もしない
    console.error(e);
  }

  window.getSelection().removeAllRanges();
  updateRibbonActionButtons();
  scheduleAutoRender();
}

function closestBlock(node) {
  let n = node.nodeType === 1 ? node : node.parentElement;
  while (n && n.parentElement !== el.editorBody && n !== el.editorBody) {
    n = n.parentElement;
  }
  return n || el.editorBody;
}

// 選択範囲が含む段落(<p>)をすべて取得する。Range.toString()は段落境界に改行を
// 挿入しないため(複数行の選択が1行に潰れてしまう)、見出し化と同じ「段落単位」の
// 考え方で開始段落〜終了段落を辿り、行単位のテキストを組み立て直す(5.10のNPC自動抽出で使用)。
function getParagraphsInRange(range) {
  const startBlock = closestBlock(range.startContainer);
  const endBlock = closestBlock(range.endContainer);
  const result = [];
  let node = startBlock;
  while (node) {
    // innerHTML組み立て時の改行文字がテキストノードとして残っていることがあるため、
    // 段落要素(nodeType===1)だけを対象にする(buildSectionTreeと同じ考え方)。
    if (node.nodeType === 1) result.push(node);
    if (node === endBlock) break;
    node = node.nextSibling;
  }
  return result;
}

function getRawTextFromRange(range) {
  return getParagraphsInRange(range)
    .map((p) => plainTextExcludingCopyButtons(p))
    .join("\n");
}

// 見出し化(5.4): 選択範囲を独立した段落に切り出し、その段落全体を見出しにする。
// (アウトライン・トグル構造の組み立てを単純にするため、見出しは常に段落単位で持つ)
//
// 注意: トリプルクリックでの行選択は、選択範囲の終端が次の段落の先頭にまで
// 及ぶことがある(ブラウザの仕様)。その場合 range.commonAncestorContainer が
// editorBody 自体になってしまい、段落単位の処理が崩れるため、選択の開始位置
// (range.startContainer)を基準に対象段落を決め、終端がその段落の外に出ている
// ときは段落の末尾に丸める。
function applyHeadingMark(range) {
  const blockEl = closestBlock(range.startContainer);
  const tagName = blockEl.tagName === "P" ? "p" : "div";

  let endContainer = range.endContainer;
  let endOffset = range.endOffset;
  if (!blockEl.contains(endContainer)) {
    endContainer = blockEl;
    endOffset = blockEl.childNodes.length;
  }

  const afterRange = document.createRange();
  afterRange.setStart(endContainer, endOffset);
  afterRange.setEnd(blockEl, blockEl.childNodes.length);
  const afterFrag = afterRange.extractContents();

  const selectedRange = document.createRange();
  selectedRange.setStart(range.startContainer, range.startOffset);
  selectedRange.setEnd(endContainer, endOffset);
  const selectedFrag = selectedRange.extractContents();

  const headingP = document.createElement(tagName);
  const mark = document.createElement("span");
  mark.className = "h-mark";
  mark.dataset.hid = uid("h");
  mark.dataset.level = "1";
  mark.appendChild(selectedFrag);
  headingP.appendChild(mark);

  blockEl.parentNode.insertBefore(headingP, blockEl.nextSibling);

  if (afterFrag.textContent.trim() !== "") {
    const afterP = document.createElement(tagName);
    afterP.appendChild(afterFrag);
    // 見出しを段落の途中から切り出すと、直前で行を終えていた<br>が残りの先頭に来て
    // 空行になってしまう。段落が分かれた時点で不要なので落とす(5.20)。
    trimLeadingLineBreaks(afterP);
    headingP.parentNode.insertBefore(afterP, headingP.nextSibling);
  }

  trimTrailingLineBreaks(blockEl);
  if (blockEl.textContent.trim() === "") {
    blockEl.remove();
  }

  updateHeadingIndent(mark);
}

function applyDecorationMark(range, type) {
  const tag = type === "bold" ? "strong" : type === "italic" ? "em" : "u";
  const wrapper = document.createElement(tag);
  wrapper.appendChild(range.extractContents());
  range.insertNode(wrapper);
}

let cpCounter = 0;

function buildCpButton(cpId) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "cp-btn";
  btn.dataset.cpid = cpId;
  btn.textContent = "📋コピー";
  // ボタンの文言は編集させない(2026-11-20、Mikoto要望。ボタンの行の扱いは
  // repairCopyRanges・caretOnCopyButtonLine参照)
  btn.contentEditable = "false";
  return btn;
}

function wrapAsCpTarget(fragment, cpId) {
  const wrapper = document.createElement("span");
  wrapper.className = "cp-wrap";
  wrapper.dataset.cpid = cpId;
  const target = document.createElement("span");
  target.className = "cp-target";
  target.dataset.cpid = cpId;
  target.appendChild(fragment);
  wrapper.appendChild(target);
  return wrapper;
}

// コピー範囲は引用ブロックのようにまとめて表示する(2026-07-23、Mikoto要望)。
// <span>のままdisplay:blockにすることで、<p>の中に入れてもHTMLとして不正にならない
// ようにしている(<div>を<p>の中に入れると構造が壊れるため)。
//
// 複数段落にまたがる選択の場合、1つの<span>で複数の<p>をまたいで包むと
// (extractContentsが返す複数の<p>を1つのspanに入れることになり)HTML構造が
// 壊れ、後から同じ範囲を選び直しても解除(トグルオフ)できなくなる不具合があった
// (2026-07-25、Mikoto報告)。そのため、段落ごとに個別の.cp-wrapで包み、
// 同じcpidを共有させることで「1つのコピー範囲」として扱う。コピーボタンは
// 最後の段落のwrapperにだけ設置する。
//
// ただし段落ごとに別々の.cp-wrapになったことで、見た目が1行ごとに区切られた
// 状態になってしまった(2026-07-25、Mikoto報告)。そのため各wrapperに
// cp-wrap--first/mid/lastを付けて継ぎ目なく連結して見えるようにし、さらに
// 最後の段落以外は<p>自体の下マージンを0にして段落間の隙間を消している
// (解除時はremoveCopyButtonMarkで元に戻す)。
/* ------------------------------------------------------------
 * コピー範囲を作る選択の両端から、改行・段落の区切りを外す(2026-12-09、Mikoto報告:
 * コピー範囲を作ると、範囲の中に意図しない空行が入ることがある)
 *
 * 選択の端が文字ではなく改行・段落の区切りにかかっていると、その「中身の無い部分」まで
 * 範囲に取り込まれ、範囲の中の空行として表示されていた。Chromeで次の3つを再現した。
 *   1. 終わりが次の段落の先頭(トリプルクリックや、次の行の頭までのドラッグで起きる)
 *      → 次の段落の分の空の.cp-wrapができ、範囲の末尾(ボタンの行の上)が空行になる
 *   2. 始まりが前の段落の末尾 → 範囲の先頭に空の段落(空行)ができる
 *   3. 始まりが行末(<br>の直前) → <br>ごと範囲に入り、範囲の先頭が空行になる
 * そこで、範囲を作る前に、両端の<br>・段落の区切り・改行/空白だけの文字ノード
 * (読み込み時の改行の残り)を飛ばして、最初と最後の文字まで縮める。範囲の途中の空行は
 * 意図して入れたものとして残す。字下げの全角スペースは文字として扱い、外さない。
 * 文字が1つも無い選択は、そのままにする。
 * ------------------------------------------------------------ */
function trimCopyRangeEdges(range) {
  const root = range.commonAncestorContainer.nodeType === 1
    ? range.commonAncestorContainer
    : range.commonAncestorContainer.parentNode;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts = [];
  for (let n = walker.currentNode.nodeType === 3 ? walker.currentNode : walker.nextNode(); n; n = walker.nextNode()) {
    if (range.intersectsNode(n)) texts.push(n);
  }
  // 範囲に入っている部分([from, to))に、改行・半角空白以外の文字があるか
  const portion = (t) => {
    const from = t === range.startContainer ? range.startOffset : 0;
    const to = t === range.endContainer ? range.endOffset : t.data.length;
    return { from, to, text: t.data.slice(from, to) };
  };
  const isBlank = (s) => /^[\r\n\t ]*$/.test(s);
  const first = texts.find((t) => !isBlank(portion(t).text));
  if (!first) return range;
  const last = [...texts].reverse().find((t) => !isBlank(portion(t).text));

  const fp = portion(first);
  const lp = portion(last);
  const startLead = fp.text.match(/^[\r\n\t ]*/)[0].length;
  const endTrail = lp.text.match(/[\r\n\t ]*$/)[0].length;
  const trimmed = document.createRange();
  trimmed.setStart(first, fp.from + startLead);
  trimmed.setEnd(last, lp.to - endTrail);

  // 端が装飾(太字など)の文字の端にあるときは、装飾の外側まで広げる。内側のままだと
  // extractContentsが空の装飾要素(<b></b>)を元の位置に残し、それが範囲の後ろ(前)に
  // 中身の無い段落=空行として切り離されていた。段落・コピー範囲・見出しの要素は越えない。
  const isEdgeStop = (n) => !n || n === el.editorBody || n.parentNode === el.editorBody ||
    (n.classList && (n.classList.contains("cp-wrap") || n.classList.contains("cp-target") || n.classList.contains("h-mark")));
  if (trimmed.startOffset === 0) {
    let n = trimmed.startContainer;
    while (n.parentNode && !isEdgeStop(n.parentNode) && n.parentNode.firstChild === n) n = n.parentNode;
    if (n !== trimmed.startContainer) trimmed.setStartBefore(n);
  }
  const endLen = trimmed.endContainer.nodeType === 3 ? trimmed.endContainer.data.length : trimmed.endContainer.childNodes.length;
  if (trimmed.endOffset === endLen) {
    let n = trimmed.endContainer;
    while (n.parentNode && !isEdgeStop(n.parentNode) && n.parentNode.lastChild === n) n = n.parentNode;
    if (n !== trimmed.endContainer) trimmed.setEndAfter(n);
  }
  return trimmed;
}

function applyCopyButtonMark(range) {
  cpCounter++;
  const cpId = "cp_" + cpCounter + "_" + Date.now().toString(36);
  const paragraphs = getParagraphsInRange(range);

  if (paragraphs.length <= 1) {
    const wrapper = wrapAsCpTarget(range.extractContents(), cpId);
    wrapper.appendChild(buildCpButton(cpId));
    range.insertNode(wrapper);
    repairCopyRanges();
    return;
  }

  const firstP = paragraphs[0];
  const lastP = paragraphs[paragraphs.length - 1];

  paragraphs.forEach((p) => {
    const subRange = document.createRange();
    subRange.setStart(p === firstP ? range.startContainer : p, p === firstP ? range.startOffset : 0);
    subRange.setEnd(p === lastP ? range.endContainer : p, p === lastP ? range.endOffset : p.childNodes.length);

    const wrapper = wrapAsCpTarget(subRange.extractContents(), cpId);
    if (p === firstP) wrapper.classList.add("cp-wrap--first");
    else if (p === lastP) wrapper.classList.add("cp-wrap--last");
    else wrapper.classList.add("cp-wrap--mid");

    if (p === lastP) {
      wrapper.appendChild(buildCpButton(cpId));
    } else {
      p.style.marginBottom = "0";
    }
    subRange.insertNode(wrapper);
  });
  repairCopyRanges();
}

// 同じcpidを持つ.cp-wrapの並びを見直し、見た目とボタン位置を整え直す。
// 段落の分割・結合でwrapの数が変わったあとに呼ぶ(applyCopyButtonMarkと同じ規則:
// ボタンは最後の段落だけ、最後以外は<p>の下マージンを0にして継ぎ目を消す)。
function syncCopyWrapChain(cpId) {
  const wraps = Array.from(el.editorBody.querySelectorAll(`.cp-wrap[data-cpid="${cpId}"]`));
  if (wraps.length === 0) return;
  const last = wraps[wraps.length - 1];

  wraps.forEach((w, i) => {
    w.classList.remove("cp-wrap--first", "cp-wrap--mid", "cp-wrap--last");
    if (wraps.length > 1) {
      if (i === 0) w.classList.add("cp-wrap--first");
      else if (w === last) w.classList.add("cp-wrap--last");
      else w.classList.add("cp-wrap--mid");
    }

    const btn = w.querySelector(".cp-btn");
    if (w === last) {
      if (!btn) w.appendChild(buildCpButton(cpId));
    } else if (btn) {
      btn.remove();
    }

    const p = w.parentNode;
    if (p && p.style) p.style.marginBottom = w === last ? "" : "0";
  });
}

// 中身が空になった.cp-targetは高さが潰れてしまうため、<br>で1行分を確保する。
function ensureCopyTargetHeight(target) {
  if (!target) return;
  if (target.childNodes.length === 0) target.appendChild(document.createElement("br"));
}

/* ------------------------------------------------------------
 * コピー範囲の構造を保つ(2026-11-20、Mikoto報告・要望)
 *
 * コピー範囲は <p><span.cp-wrap><span.cp-target>文章</span><button.cp-btn/></span></p>
 * の形で、.cp-wrap・.cp-target はどちらも見た目だけブロックにした<span>。
 * 段落の途中の行にコピーボタンを設置すると、範囲の後ろの行(<br>以降)が同じ<p>の中に
 * 残っていた。これが2つの不具合の原因だった。
 *   1. 範囲の直後に残った<br>が、ブロックの直後で空行として表示される(段落の途中に
 *      設置したときだけ空行が入る、という食い違い)。
 *   2. その行の先頭でのバックスペースは「段落の先頭」と判定されず(caretIsAtBlockStart)、
 *      自前の結合処理(mergeBlocks)ではなくブラウザ既定の削除に任されていた。ブラウザは
 *      見た目だけブロックの<span>をどう結合するか独自に判断するため、文章がボタンの後ろ
 *      (ボタンの行の末尾)に入ったり、コピー範囲の途中に入ったりしていた(Chromeで
 *      前者を再現。後者はiPhone Safariでの報告で、同じ原因と判断した。推測です)。
 * そこで「コピー範囲は常に段落の末尾で終わる」ことにし、範囲の後ろに文章が続く場合は
 * そこで段落を分ける(段落の区切りが空行の代わりになる)。後ろが改行・空白だけなら
 * 取り除く。あわせて、ボタンの行(.cp-target の後ろ)には文字を入れさせない
 * (caretOnCopyButtonLine・selectionchangeでのカーソル移動・beforeinputでの入力拒否)。
 * ブラウザの既定処理などで構造が崩れた場合も、入力のたびにここで元の形に直す。
 * ------------------------------------------------------------ */

// .cp-wrap の中の、.cp-target・ボタン以外のもの(ブラウザが紛れ込ませた文章など)を
// 正しい位置へ戻す。.cp-target より前のもの→範囲の先頭、ボタンより前→範囲の末尾、
// ボタンより後ろ→範囲の外(直後。段落の切り離しはisolateCopyRangeEndが行う)。
function repairCopyWrapInside(wrap) {
  const target = Array.from(wrap.children).find((c) => c.classList.contains("cp-target"));
  if (!target) return false;
  const btn = Array.from(wrap.children).find((c) => c.classList.contains("cp-btn"));
  if (btn && btn.contentEditable !== "false") btn.contentEditable = "false";
  let changed = false;
  let seenTarget = false;
  let seenBtn = false;
  const before = document.createDocumentFragment();
  const outside = document.createDocumentFragment();
  Array.from(wrap.childNodes).forEach((n) => {
    if (n === target) { seenTarget = true; return; }
    if (n === btn) { seenBtn = true; return; }
    changed = true;
    if (n.nodeType === 3 && n.data === "") { n.remove(); return; }
    if (n.nodeType === 1 && n.classList.contains("cp-btn")) { n.remove(); return; } // 重複したボタン
    if (!seenTarget) before.appendChild(n);
    else if (!seenBtn) target.appendChild(n);
    else outside.appendChild(n);
  });
  if (before.firstChild) target.insertBefore(before, target.firstChild);
  if (outside.firstChild && wrap.parentNode) wrap.parentNode.insertBefore(outside, wrap.nextSibling);
  return changed;
}

// コピー範囲(.cp-wrap)の後ろに同じ段落の内容が続いていれば、そこで段落を分ける。
// 改行・空白だけなら取り除く(これが「範囲の直後の空行」の正体だったため)。
function isolateCopyRangeEnd(wrap) {
  const block = wrap.parentNode;
  if (!block || block.parentNode !== el.editorBody) return false;
  const after = [];
  for (let n = wrap.nextSibling; n; n = n.nextSibling) after.push(n);
  if (after.length === 0) return false;
  const meaningful = (n) => !(n.nodeType === 3 && n.data.trim() === "") && n.nodeName !== "BR";
  if (!after.some(meaningful)) {
    after.forEach((n) => n.remove());
    return true;
  }
  const p = document.createElement(block.tagName === "DIV" ? "div" : "p");
  p.style.marginLeft = block.style.marginLeft;
  after.forEach((n) => p.appendChild(n));
  while (p.firstChild && !meaningful(p.firstChild)) p.firstChild.remove();
  block.parentNode.insertBefore(p, block.nextSibling);
  p.querySelectorAll(".cp-wrap").forEach((w) => { if (w.dataset.cpid) syncCopyWrapChain(w.dataset.cpid); });
  return true;
}

// コピー範囲(.cp-wrap)の前に同じ段落の内容があれば、そこで段落を分ける。改行・空白だけ
// なら取り除く(2026-11-25、Mikoto報告: コピー範囲の前に1行空行が入る)。段落の途中の行から
// 範囲を作ると、前の行と範囲の間の<br>が残り、見た目だけブロックの範囲の手前で空行として
// 表示されていた。isolateCopyRangeEndと対にして「コピー範囲は常に段落の先頭から始まる」
// ことにし、前に文章がある場合だけ段落の区切り(空行ではない)を入れる。
function isolateCopyRangeStart(wrap) {
  const block = wrap.parentNode;
  if (!block || block.parentNode !== el.editorBody) return false;
  const before = [];
  for (let n = wrap.previousSibling; n; n = n.previousSibling) before.unshift(n);
  if (before.length === 0) return false;
  const meaningful = (n) => !(n.nodeType === 3 && n.data.trim() === "") && n.nodeName !== "BR";
  if (!before.some(meaningful)) {
    before.forEach((n) => n.remove());
    return true;
  }
  const p = document.createElement(block.tagName === "DIV" ? "div" : "p");
  p.style.marginLeft = block.style.marginLeft;
  before.forEach((n) => p.appendChild(n));
  // 範囲の手前の行を終える<br>は、段落の区切りが代わりになるので取り除く
  while (p.lastChild && !meaningful(p.lastChild)) p.lastChild.remove();
  block.parentNode.insertBefore(p, block);
  p.querySelectorAll(".cp-wrap").forEach((w) => { if (w.dataset.cpid) syncCopyWrapChain(w.dataset.cpid); });
  return true;
}

// 本文中のすべてのコピー範囲の構造を整える。変更があった場合は、カーソル位置を保つ。
function repairCopyRanges() {
  const wraps = Array.from(el.editorBody.querySelectorAll(".cp-wrap"));
  if (wraps.length === 0) return false;
  const sel = window.getSelection();
  const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
  const caretNode = range && range.collapsed ? range.startContainer : null;
  const caretOffset = range ? range.startOffset : 0;

  let changed = false;
  const cpIds = new Set();
  wraps.forEach((w) => {
    if (!w.isConnected) return;
    if (w.dataset.cpid) cpIds.add(w.dataset.cpid);
    if (repairCopyWrapInside(w)) changed = true;
  });
  wraps.forEach((w) => { if (w.isConnected && isolateCopyRangeEnd(w)) changed = true; });
  wraps.forEach((w) => { if (w.isConnected && isolateCopyRangeStart(w)) changed = true; });
  if (!changed) return false;
  cpIds.forEach((id) => syncCopyWrapChain(id));
  el.editorBody.querySelectorAll(".cp-target").forEach(ensureCopyTargetHeight);

  // 文字ノードの中にあったカーソルは、ノードごと動かすと外れてしまうので置き直す
  if (caretNode && caretNode.isConnected && el.editorBody.contains(caretNode)) {
    const max = caretNode.nodeType === 3 ? caretNode.data.length : caretNode.childNodes.length;
    const caret = document.createRange();
    caret.setStart(caretNode, Math.min(caretOffset, max));
    caret.collapse(true);
    sel.removeAllRanges();
    sel.addRange(caret);
  }
  return true;
}

// カーソルが「ボタンの行」(.cp-target より後ろ、またはコピー範囲の直後)にあれば、
// そのコピー範囲(.cp-wrap)を返す。
function caretOnCopyButtonLine(range) {
  if (!range) return null;
  const node = range.startContainer;
  if (!el.editorBody.contains(node)) return null;
  const wrap = findAncestorMark(node, (n) => n.classList && n.classList.contains("cp-wrap"));
  if (wrap) {
    const target = wrap.querySelector(".cp-target");
    if (!target) return null;
    if (target === node || target.contains(node)) return null;
    // .cp-target より前(範囲の先頭)はボタンの行ではない
    const startOfTarget = document.createRange();
    startOfTarget.setStartBefore(target);
    if (range.compareBoundaryPoints(Range.START_TO_START, startOfTarget) <= 0) return null;
    return wrap;
  }
  // 段落の中で、コピー範囲の直後(=段落の末尾。isolateCopyRangeEndにより後ろには何も無い)
  if (node.nodeType === 1 && node.parentNode === el.editorBody) {
    const prev = node.childNodes[range.startOffset - 1];
    if (prev && prev.classList && prev.classList.contains("cp-wrap")) return prev;
  }
  return null;
}

// コピー範囲の文章の末尾(範囲を終える<br>があればその手前)にカーソルを置く。
function placeCaretAtCopyTargetEnd(target) {
  const sel = window.getSelection();
  const caret = document.createRange();
  const last = target.lastChild;
  if (last && last.nodeName === "BR") caret.setStartBefore(last);
  else caret.setStart(target, target.childNodes.length);
  caret.collapse(true);
  sel.removeAllRanges();
  sel.addRange(caret);
}

// カーソルがボタンの行に入ったら、編集できる位置へ移す。下・右への矢印キーで来たときや、
// コピー範囲より下をタップ・クリックしたときは次の段落の先頭へ、それ以外(ボタンの横の
// タップ・上への移動など)はコピー範囲の文章の末尾へ移す。
//
// 移すのは、カーソルがボタンの行で止まったときだけにする(2026-11-20、Mikoto報告:
// 指でタップしたカーソルが狙った場所から離れた位置に出る/指を動かしてもカーソルが
// なかなか動かない)。当初はカーソルがボタンの行に入った瞬間に移していたため、指で
// カーソルを引きずっている途中や、iPhoneのスペースキー長押しでカーソルを動かしている
// 途中にコピー範囲を通ると、そのたびにカーソルを引き戻していた。また、コピー範囲のすぐ
// 下を狙ったタップがボタンの行と判定されると、コピー範囲の文章の末尾(離れた位置)へ
// 飛ばしていた(どちらも推測。iPhone実機では未確認)。そこで、指・マウスのボタンが
// 押されている間は何もせず、カーソルの移動が落ち着いてから(CARET_SETTLE_MS)判定する。
// ボタンの行で入力しようとしたときは、待たずにすぐ移す(beforeinputのガード参照)。
const CARET_SETTLE_MS = 350;
let lastCaretMoveForward = false;
let pointerIsDown = false;
let lastPointerY = null;
let caretSettleTimer = null;
el.editorBody.addEventListener("keydown", (e) => {
  lastCaretMoveForward = e.key === "ArrowDown" || e.key === "ArrowRight";
  lastPointerY = null;
});
el.editorBody.addEventListener("touchstart", () => { pointerIsDown = true; }, { passive: true });
el.editorBody.addEventListener("mousedown", () => { pointerIsDown = true; });
const onPointerRelease = (y) => {
  if (!pointerIsDown) return;
  pointerIsDown = false;
  lastPointerY = y;
  lastCaretMoveForward = false;
  scheduleCaretSettleCheck();
};
document.addEventListener("touchend", (e) => {
  if (e.touches.length > 0) return;
  const t = e.changedTouches && e.changedTouches[0];
  onPointerRelease(t ? t.clientY : null);
}, { passive: true });
document.addEventListener("touchcancel", () => onPointerRelease(null), { passive: true });
document.addEventListener("mouseup", (e) => onPointerRelease(e.clientY));

function scheduleCaretSettleCheck() {
  clearTimeout(caretSettleTimer);
  if (pointerIsDown) return;
  caretSettleTimer = setTimeout(() => moveCaretOffCopyButtonLine(false), CARET_SETTLE_MS);
}

function moveCaretOffCopyButtonLine(immediate) {
  if (state.mode !== "edit") return;
  if (!immediate && pointerIsDown) return;
  clearTimeout(caretSettleTimer);
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return;
  const wrap = caretOnCopyButtonLine(sel.getRangeAt(0));
  if (!wrap) return;
  let forward = lastCaretMoveForward;
  if (!forward && lastPointerY !== null) {
    // コピー範囲(の背景)より下を指した場合は、次の段落を狙ったものとみなす
    forward = lastPointerY > wrap.getBoundingClientRect().bottom;
  }
  lastCaretMoveForward = false;
  lastPointerY = null;
  const block = wrap.parentNode;
  const next = forward && block ? block.nextElementSibling : null;
  if (next) {
    const nextTarget = next.querySelector(".cp-target");
    const caret = document.createRange();
    if (nextTarget && next.firstElementChild === nextTarget.parentNode) caret.setStart(nextTarget, 0);
    else caret.setStart(next, 0);
    caret.collapse(true);
    sel.removeAllRanges();
    sel.addRange(caret);
    return;
  }
  const target = wrap.querySelector(".cp-target");
  if (target) placeCaretAtCopyTargetEnd(target);
}

// カーソルから .cp-target の終わりまでに、文字も<br>も無いか。
function caretIsAtCopyTargetEnd(range, target) {
  const after = document.createRange();
  try {
    after.setStart(range.startContainer, range.startOffset);
    after.setEnd(target, target.childNodes.length);
  } catch (err) {
    return false;
  }
  if (rangeTextForPosition(after) !== "") return false;
  const holder = document.createElement("div");
  holder.appendChild(after.cloneContents());
  return !holder.querySelector("br");
}

// コピー範囲の中でEnterを押したときに、通常の本文と同じく「1回で段落が変わる」
// ようにする(2026-08-01、Mikoto報告)。
//
// .cp-wrapは<p>の中に入れられるよう<span>で作っている(display:blockで見た目だけ
// ブロックにしている。applyCopyButtonMarkのコメント参照)。そのためブラウザはEnterで
// <p>を分割せず<br>を入れてしまい、通常の本文では1回で段落が変わるのに、コピー範囲の
// 中では2回押さないと変わらない、という食い違いが起きていた。さらに<br>はコピー時の
// テキストに改行として現れないため、貼り付けたときの空行の数も不揃いになっていた。
// ここで段落の分割を自前で行い、複数段落のコピー範囲と同じ構造(段落ごとに1つの
// .cp-wrapを持ち、同じcpidを共有する)に揃える。
function splitCopyWrapAtCaret(wrap, range) {
  const target = wrap.querySelector(".cp-target");
  if (!target) return false;
  const p = wrap.parentNode;
  if (!p || p.parentNode !== el.editorBody) return false;
  if (!target.contains(range.startContainer) && range.startContainer !== target) return false;

  const cpId = wrap.dataset.cpid;
  if (!range.collapsed) range.deleteContents();

  // カーソル位置から.cp-targetの末尾までを新しい段落へ移す
  const tail = document.createRange();
  tail.setStart(range.startContainer, range.startOffset);
  tail.setEnd(target, target.childNodes.length);
  const tailFragment = tail.extractContents();

  const newP = document.createElement(p.tagName === "DIV" ? "div" : "p");
  const newWrap = wrapAsCpTarget(tailFragment, cpId);
  newP.appendChild(newWrap);
  // splitPlainBlockAtCaretと同じ理由で、見出しレベルのインデントを引き継ぐ。
  newP.style.marginLeft = p.style.marginLeft;
  p.parentNode.insertBefore(newP, p.nextSibling);

  // カーソルが改行の直前(文末)にあった場合、その改行がtailFragmentの先頭に
  // 含まれてしまう。段落の境界では行を終える<br>は不要なので落とす
  // (2026-08-13、Mikoto要望: 文末でEnterを押しても段落分けできるようにした)。
  // 装飾タグの途中で切れると空の装飾タグが先頭に残り、<br>の除去が素通りしてしまう
  // ため、先に空の装飾タグを消しておく(splitPlainBlockAtCaretと同じ理由)。
  const newTarget = newWrap.querySelector(".cp-target");
  removeEmptyDecorations(newTarget);
  trimLeadingLineBreaks(newTarget);
  removeEmptyDecorations(target);
  trimTrailingLineBreaks(target);
  ensureCopyTargetHeight(target);
  ensureCopyTargetHeight(newTarget);
  syncCopyWrapChain(cpId);

  const sel = window.getSelection();
  const caret = document.createRange();
  caret.setStart(newTarget, 0);
  caret.collapse(true);
  sel.removeAllRanges();
  sel.addRange(caret);
  return true;
}

// Enterキーの挙動(5.20、2026-08-13、Mikoto要望。判定方法は2026-08-13に作り直した)。
//
// Enter1回で「詰まった改行」、2回で「段落が変わる」。判定は状態やキーの連打間隔に
// 頼らず、「カーソルが行の先頭にいるか」だけで決める。行の先頭にいるということは、
// 直前の行が改行で終わっている状態なので、その改行を段落の区切りに変える。
// これにより、あとから改行の位置にカーソルを置いてEnterを1回押すだけでも段落分けに
// できる(Mikoto要望)。
//
// 以前は「カーソルの直前のノードが<br>か」で見ていたが、カーソルが装飾やコピー範囲の
// 内側に入っていると隣接ノードが<br>にならず、段落が分かれたり分かれなかったりする
// 原因になっていた(2026-08-13、Mikoto報告)。段落の先頭からカーソルまでのテキストを
// 組み立てて、改行で終わっているかで判定する方式に変えて安定させた。
//
// 2026-08-13に「改行の直前(下に行が続く文末)でEnter1回でも段落分け」にする判定
// (caretIsRightBeforeLineBreak)を加えたが、「Enter1回で改行、2回で段落分け」の
// 基本ルールが崩れるため2026-09-28に取りやめた(Mikoto要望)。文末でのEnter1回は改行になる。
//
// Enterはブラウザによってkeydownの内容が異なるため、入力の種類が明示される
// beforeinputで判定する(iOSのソフトウェアキーボード対策)。
function caretIsAtLineStart(range) {
  if (!range.collapsed) return false;
  const block = closestBlock(range.startContainer);
  if (!block || block === el.editorBody) return false;
  const head = document.createRange();
  head.selectNodeContents(block);
  try {
    head.setEnd(range.startContainer, range.startOffset);
  } catch (err) {
    return false;
  }
  const holder = document.createElement("div");
  holder.appendChild(head.cloneContents());
  holder.querySelectorAll(".cp-btn").forEach((b) => b.remove());
  holder.querySelectorAll("br").forEach((br) => br.replaceWith(document.createTextNode("\n")));
  return /\n$/.test(holder.textContent || "");
}

// nodeの後ろから段落の終わりまでに、文字か<br>が残っているか。
function hasLineContentAfter(node, block) {
  const after = document.createRange();
  try {
    after.setStartAfter(node);
    after.setEnd(block, block.childNodes.length);
  } catch (err) {
    return true;
  }
  if (rangeTextForPosition(after) !== "") return true;
  const holder = document.createElement("div");
  holder.appendChild(after.cloneContents());
  return !!holder.querySelector("br");
}

// 範囲に含まれるテキスト(コピペボタンのラベルは除く)。位置の判定に使う。
function rangeTextForPosition(range) {
  const holder = document.createElement("div");
  holder.appendChild(range.cloneContents());
  holder.querySelectorAll(".cp-btn").forEach((b) => b.remove());
  return holder.textContent || "";
}

// カーソルの直前にある<br>を取り除く。装飾やコピー範囲の内側にカーソルがあると
// 隣接ノードでは見つからないため、段落の中の<br>を文書順に辿って探す。
function removeLineBreakBeforeCaret(block) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  const range = sel.getRangeAt(0);
  const brs = Array.from(block.querySelectorAll("br"));
  for (let i = brs.length - 1; i >= 0; i--) {
    const br = brs[i];
    const ref = document.createRange();
    ref.setStartBefore(br);
    // カーソルより後ろの<br>は対象外
    if (range.compareBoundaryPoints(Range.START_TO_START, ref) <= 0) continue;
    // <br>とカーソルの間に文字があるなら、それは前の行の改行なので触らない
    const between = document.createRange();
    between.setStartAfter(br);
    try { between.setEnd(range.startContainer, range.startOffset); } catch (err) { return false; }
    if (rangeTextForPosition(between) !== "") return false;
    br.remove();
    return true;
  }
  return false;
}

// カーソルから段落の終わりまでに文字が無いとき、そこに残る<br>(ブラウザが行の高さを
// 確保するために置くもの)を取り除く。
function removeTrailingLineBreaksAfterCaret(block) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  const range = sel.getRangeAt(0);
  const tail = document.createRange();
  try {
    tail.setStart(range.startContainer, range.startOffset);
    tail.selectNodeContents(block);
    tail.setStart(range.startContainer, range.startOffset);
  } catch (err) {
    return false;
  }
  if (rangeTextForPosition(tail) !== "") return false;
  let removed = false;
  Array.from(block.querySelectorAll("br")).forEach((br) => {
    const ref = document.createRange();
    ref.setStartBefore(br);
    if (range.compareBoundaryPoints(Range.START_TO_START, ref) > 0) return; // カーソルより前
    br.remove();
    removed = true;
  });
  return removed;
}

// 改行を段落の区切りに変える。カーソルの手前に続く<br>はすべて段落の区切りに
// 吸収されるので取り除く。行末で分ける場合は、ブラウザが高さ確保のために置いた
// カーソル以降の<br>も落とす。これを消さないと分割後の前の段落に空行が残る。
function consumeLineBreaksBeforeCaret(block) {
  let removed = false;
  while (removeLineBreakBeforeCaret(block)) removed = true;
  if (removed) removeTrailingLineBreaksAfterCaret(block);
  return removed;
}

// 段落を分けたあとに残る、中身の無い装飾タグを取り除く。
function removeEmptyDecorations(block) {
  if (!block) return;
  block.querySelectorAll("strong, em, u, b, i").forEach((n) => {
    if (n.childNodes.length === 0 || (n.textContent === "" && !n.querySelector("br"))) n.remove();
  });
}

// 段落を切り出したときに端に残る<br>を落とす。段落の境界では行を終える<br>は不要なため。
// extractContentsは切れ目に中身の無いテキストノードを残すことがあるので、それも飛ばす。
function trimEdgeLineBreaks(block, edge) {
  while (block) {
    const node = edge === "first" ? block.firstChild : block.lastChild;
    if (!node) return;
    if (node.nodeType === 3 && node.data === "") { node.remove(); continue; }
    if (node.nodeName === "BR") { node.remove(); continue; }
    return;
  }
}

function trimLeadingLineBreaks(block) { trimEdgeLineBreaks(block, "first"); }
function trimTrailingLineBreaks(block) { trimEdgeLineBreaks(block, "last"); }

// 中身が空になった段落は高さが潰れるため、<br>で1行分を確保する。
function ensureBlockHeight(block) {
  if (block && block.childNodes.length === 0) block.appendChild(document.createElement("br"));
}

// 詰まった改行(<br>)の挿入。コピー範囲(.cp-wrap)はCSSでdisplay:blockにした<span>で
// 作っている(見た目だけブロックにする実装、5.12参照)ため、ブラウザ純正の
// execCommand("insertLineBreak")に任せると、この「タグはspanだが見た目はblock」という
// 食い違いをどう扱うかがブラウザの内部判断に委ねられ、.cp-wrapが入れ子に複製される
// ことがあった(2026-08-13、Mikoto報告。「エンター一回の改行操作でコピペボタンが
// 入れ子構造になる」)。ブラウザの挙動に依存しないよう、<br>の挿入をRange APIで
// 自前で行うようにした(段落分割を自前で行っているsplitCopyWrapAtCaret/
// applyHeadingMarkと同じ方針)。
function insertLineBreakAtCaret(range) {
  if (!range.collapsed) range.deleteContents();
  const br = document.createElement("br");
  range.insertNode(br);

  // 行の末尾に改行を入れた場合、その後に何も続かないと1行分の高さが確保されない
  // (ブラウザの表示上の性質)。もう1つ<br>を続けて高さを保つが、カーソルは
  // 最初のbrの直後(=新しい行の先頭)に置く。
  // 以前は「br.nextSiblingが無いか」で判定していたが、テキストの末尾にカーソルが
  // あるとinsertNodeがテキストを分割して空のテキストノードを後ろに残すため、
  // 段落末尾でも「後ろに何かある」と誤判定され、新しい行が表示されずカーソルが
  // 動かなかった(2026-09-28、Mikoto報告: 段落末尾でEnter1回の改行ができない)。
  // 段落の終わりまでに文字や<br>が残っているかで判定する。
  const block = closestBlock(br);
  if (block && !hasLineContentAfter(br, block)) {
    br.parentNode.insertBefore(document.createElement("br"), br.nextSibling);
  }

  const sel = window.getSelection();
  const caret = document.createRange();
  caret.setStartAfter(br);
  caret.collapse(true);
  sel.removeAllRanges();
  sel.addRange(caret);
}

// 段落の分割(コピー範囲でない通常の本文)。splitCopyWrapAtCaretと同じ考え方で、
// カーソル位置から段落末尾までを新しい段落へ切り出す。native execCommandに
// 頼らないことで、上記のコピー範囲と同じくブラウザの内部判断のばらつきを避ける。
function splitPlainBlockAtCaret(block, range) {
  const tagName = block.tagName === "DIV" ? "div" : "p";
  const tail = document.createRange();
  tail.setStart(range.startContainer, range.startOffset);
  tail.setEnd(block, block.childNodes.length);
  const tailFragment = tail.extractContents();

  const newBlock = document.createElement(tagName);
  newBlock.appendChild(tailFragment);
  // 見出しの中で分割すると、extractContentsが見出しの印(.h-mark)を同じIDのまま
  // 複製して新しい段落に持ち込み、空の見出しができてしまう(2026-09-28、Mikoto報告)。
  // 見出しは段落1つにつき1つなので、新しい段落側の印は外して本文にする。
  newBlock.querySelectorAll(".h-mark").forEach((m) => m.replaceWith(...m.childNodes));
  // アウトラインの見出しレベルに応じたインデント(margin-left、updateHeadingIndent
  // 参照)は段落ごとのインラインstyleで持っているため、新しく作る段落にも
  // 分割元の段落から引き継がないと、レベル2以下の章で段落分けした瞬間に
  // インデントが消えてレベル1と同じ位置に戻ってしまう(2026-09-18、Mikoto報告)。
  newBlock.style.marginLeft = block.style.marginLeft;
  // 装飾タグ(<strong>など)の途中で分割すると、切れ目に中身の空いた装飾タグが残り、
  // それが先頭にあると<br>の除去(trimLeadingLineBreaks)が素通りしてしまう。
  // 先に空の装飾タグを消してから端の<br>を落とす(2026-08-13、Mikoto報告:
  // 装飾の直後で文末Enterをすると新しい段落の先頭に空行が残っていた)。
  removeEmptyDecorations(newBlock);
  trimLeadingLineBreaks(newBlock);
  block.parentNode.insertBefore(newBlock, block.nextSibling);

  removeEmptyDecorations(block);
  trimTrailingLineBreaks(block);
  ensureBlockHeight(block);
  ensureBlockHeight(newBlock);

  const sel = window.getSelection();
  const caret = document.createRange();
  caret.setStart(newBlock, 0);
  caret.collapse(true);
  sel.removeAllRanges();
  sel.addRange(caret);
}

// カーソルから container の終わりまでに文字が残っているか(<br>は数えない)。
function hasLineContentAfterCaret(range, container) {
  const after = document.createRange();
  try {
    after.setStart(range.startContainer, range.startOffset);
    after.setEnd(container, container.childNodes.length);
  } catch (err) {
    return true;
  }
  return rangeTextForPosition(after) !== "";
}

// 見出し段落のすぐ後ろに空の本文段落を作り、そこへカーソルを移す。
function insertParagraphAfterHeading(hmark) {
  const block = closestBlock(hmark);
  // 見出しの中に残っている改行(以前のEnterで入ったもの)は不要なので落とす
  trimTrailingLineBreaks(hmark);
  const newBlock = document.createElement(block.tagName === "DIV" ? "div" : "p");
  newBlock.style.marginLeft = block.style.marginLeft; // 見出しと同じインデント(updateHeadingIndent参照)
  ensureBlockHeight(newBlock);
  block.parentNode.insertBefore(newBlock, block.nextSibling);

  const sel = window.getSelection();
  const caret = document.createRange();
  caret.setStart(newBlock, 0);
  caret.collapse(true);
  sel.removeAllRanges();
  sel.addRange(caret);
}

// コピーボタンの行は編集させない(2026-11-20、Mikoto要望。repairCopyRanges参照)。
// 以下のEnter・バックスペースの処理より先に登録し、ボタンの行での入力はここで止める。
// コピー範囲の末尾での前方削除(Delete)は、ブラウザ既定だとボタンを消してしまうため、
// 次の段落の先頭でのバックスペースと同じく、次の段落をコピー範囲の末尾へつなぐ。
el.editorBody.addEventListener("beforeinput", (e) => {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  if (!range.collapsed || !el.editorBody.contains(range.startContainer)) return;

  if (caretOnCopyButtonLine(range) && !e.inputType.startsWith("history")) {
    if (e.cancelable) e.preventDefault();
    e.stopImmediatePropagation();
    // 次の入力が通るよう、カーソルをすぐに編集できる位置へ移す
    moveCaretOffCopyButtonLine(true);
    return;
  }

  if (e.inputType === "deleteContentForward") {
    const target = findAncestorMark(range.startContainer, (n) => n.classList && n.classList.contains("cp-target"));
    if (!target || !caretIsAtCopyTargetEnd(range, target)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const block = closestBlock(target);
    const next = block && block !== el.editorBody ? block.nextElementSibling : null;
    if (!next || (next.tagName !== "P" && next.tagName !== "DIV") || next.querySelector(".h-mark")) return;
    // 次の段落が別のコピー範囲を含むときは、つなげても段落が切り離し直されるだけなので何もしない
    const nextWrap = next.querySelector(".cp-wrap");
    const wrap = target.parentNode;
    if (nextWrap && !(next.firstElementChild === nextWrap && nextWrap.dataset.cpid === wrap.dataset.cpid)) return;
    pushUndoSnapshot();
    mergeBlocks(block, next);
    repairCopyRanges();
    scheduleAutoRender();
  }
});

el.editorBody.addEventListener("beforeinput", (e) => {
  if (e.inputType !== "insertParagraph") return;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  if (!el.editorBody.contains(range.startContainer)) return;

  const wrap = findAncestorMark(range.startContainer, (n) => n.classList && n.classList.contains("cp-wrap"));
  const startNewParagraph = caretIsAtLineStart(range);

  e.preventDefault();
  pushUndoSnapshot();

  // 見出しの末尾でのEnterは、見出しの中に改行を入れず、すぐ次に本文の段落を作る
  // (2026-09-28、Mikoto報告: 見出しの末尾で段落分けすると、新しい段落の先頭に
  // 空の見出しの印が残っていた。見出しの末尾では段落分けのみで構わない、とのこと)。
  const hmark = findAncestorMark(range.startContainer, (n) => n.classList && n.classList.contains("h-mark"));
  if (hmark && range.collapsed && !hasLineContentAfterCaret(range, hmark)) {
    // 見出しと同じ段落に別の内容が入っていると、その後ろに段落ができてしまうため先に切り離す
    isolateHeading(hmark);
    insertParagraphAfterHeading(hmark);
    scheduleAutoRender();
    return;
  }

  if (!startNewParagraph) {
    insertLineBreakAtCaret(range);
  } else {
    const container = wrap ? wrap.querySelector(".cp-target") : closestBlock(range.startContainer);
    consumeLineBreaksBeforeCaret(container);
    if (wrap) {
      splitCopyWrapAtCaret(wrap, sel.getRangeAt(0));
    } else {
      splitPlainBlockAtCaret(container, sel.getRangeAt(0));
    }
  }
  scheduleAutoRender();
});

// 段落の区切りを消せるようにする(5.20、2026-08-13、Mikoto報告)。
//
// 段落の先頭でバックスペースを押したときのブラウザ既定の動作には2つ問題があった。
//   1. 空の段落にいるときは、その段落を消すだけで前後の段落は分かれたまま残るため、
//      作った段落の区切りを消す手段が無かった。
//   2. 段落どうしを結合するとき、Blinkが<span style="font-size: 0.95rem;">を
//      本文に差し込む。これは5.18で除去対象にしているiOSの編集痕跡と同じもので、
//      放っておくとカーソルの当たり判定を乱す原因になる(実測で確認)。
// そのため、段落の先頭での削除は自前で行い、前の段落へきれいに結合する。
function caretIsAtBlockStart(range, block) {
  if (!range.collapsed || !block) return false;
  const head = document.createRange();
  head.selectNodeContents(block);
  try {
    head.setEnd(range.startContainer, range.startOffset);
  } catch (err) {
    return false;
  }
  const holder = document.createElement("div");
  holder.appendChild(head.cloneContents());
  holder.querySelectorAll(".cp-btn").forEach((b) => b.remove());
  // 段落の先頭にある<br>は文字ではないので、位置の判定では無視する
  holder.querySelectorAll("br").forEach((br) => br.remove());
  return (holder.textContent || "") === "";
}

// コピー範囲の先頭でのバックスペース(2026-09-28、Mikoto要望)。
//
// 以前は、コピー範囲の先頭の文章が直前の文章の末尾につながる一方で、つながった
// 文章がコピー範囲の外に出てしまっていた。コピー範囲の先頭でバックスペースを押すのは
// 直前の文章もコピー範囲に入れたいときが多いため、逆に直前の文章をコピー範囲の中へ
// 取り込む。段落の区切りと同じく、1回目は改行した状態で取り込み(mergeBlocks参照)、
// 2回目(ブラウザ既定の改行削除)で1行につながる。
//
// 取り込む対象は、同じ段落の中でコピー範囲の直前にある1行分、それが無ければ直前の
// 段落まるごと。見出し・別のコピー範囲は取り込まない(その場合はnullを返し、従来の
// 処理に任せる。Enterで分けた同じコピー範囲の結合はmergeBlocksの特例が扱う)。
// 実行する処理を関数で返すのは、DOMを変える前にpreventDefaultとUndoの記録を
// 済ませるため。
function planPullIntoCopyRange(range) {
  const wrap = findAncestorMark(range.startContainer, (n) => n.classList && n.classList.contains("cp-wrap"));
  if (!wrap) return null;
  const target = wrap.querySelector(".cp-target");
  if (!target || !target.contains(range.startContainer)) return null;
  if (!caretIsAtBlockStart(range, target)) return null;
  const block = closestBlock(wrap);
  if (!block || block === el.editorBody || wrap.parentNode !== block) return null;

  const isStructural = (n) => n.nodeType === 1 && (n.matches(".h-mark, .cp-wrap") || n.querySelector(".h-mark, .cp-wrap"));

  // 同じ段落の中で、コピー範囲の直前にある1行分
  const lineNodes = [];
  let n = wrap.previousSibling;
  while (n && n.nodeName !== "BR") {
    if (isStructural(n)) return null;
    lineNodes.unshift(n);
    n = n.previousSibling;
  }
  const lineBreakBefore = n; // その行を終えていた<br>(無ければnull)
  const lineText = lineNodes.map((x) => x.textContent || "").join("");

  let nodes;
  let cleanup;
  if (lineText.trim() !== "") {
    nodes = lineNodes;
    // 取り込んだ行の前にあった<br>は、コピー範囲(見た目はブロック)の直前で不要になる
    cleanup = () => { if (lineBreakBefore) lineBreakBefore.remove(); };
  } else if (!lineBreakBefore) {
    // コピー範囲が段落の先頭にある: 直前の段落まるごと
    const prev = block.previousElementSibling;
    if (!prev || (prev.tagName !== "P" && prev.tagName !== "DIV")) return null;
    if (isStructural(prev)) return null;
    if ((prev.textContent || "").trim() === "") return null;
    trimTrailingLineBreaks(prev);
    nodes = Array.from(prev.childNodes);
    cleanup = () => prev.remove();
  } else {
    return null; // 直前が空行: 従来どおり
  }

  return () => {
    const frag = document.createDocumentFragment();
    nodes.forEach((x) => frag.appendChild(x));
    lineNodes.filter((x) => !nodes.includes(x)).forEach((x) => x.remove()); // 空白だけのテキストノード
    cleanup();
    const br = document.createElement("br");
    target.insertBefore(br, target.firstChild);
    target.insertBefore(frag, br);
    syncCopyWrapChain(wrap.dataset.cpid);
    placeCaretAfter(br);
  };
}

el.editorBody.addEventListener("beforeinput", (e) => {
  if (e.inputType !== "deleteContentBackward") return;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  if (!range.collapsed || !el.editorBody.contains(range.startContainer)) return;

  const pull = planPullIntoCopyRange(range);
  if (pull) {
    e.preventDefault();
    pushUndoSnapshot();
    pull();
    scheduleAutoRender();
    return;
  }

  const block = closestBlock(range.startContainer);
  if (!block || block === el.editorBody) return;
  if (!caretIsAtBlockStart(range, block)) return; // 行の途中・行頭の改行削除は既定のまま

  const prev = block.previousElementSibling;
  if (!prev || (prev.tagName !== "P" && prev.tagName !== "DIV")) return;

  e.preventDefault();
  // 見出し・コピー範囲を含む段落は見出しの段落につなげない(mergeBlocks参照)。何もしない
  if (prev.querySelector(".h-mark") && block.querySelector(".h-mark, .cp-wrap")) return;
  pushUndoSnapshot();
  mergeBlocks(prev, block);
  // コピー範囲で終わる段落に、コピー範囲を含む段落をつないだ場合などに、
  // コピー範囲の後ろへ続いた内容を段落として切り離す(repairCopyRanges参照)
  repairCopyRanges();
  scheduleAutoRender();
});

// 文字入力を「元に戻す」の履歴に記録する(2026-11-20、pushUndoSnapshot付近の説明参照)。
// Enter・段落の結合など自前で処理する入力は、その処理の中で記録済みなので、
// それらより後に登録し、取り消された(defaultPrevented)入力は記録しない。
// ブラウザ標準の取り消し(Ctrl+Z、iPadのキーボードの取り消しボタンなど)は、自前で書き換えた
// DOMを追跡できず「元に戻す」ボタンと結果が食い違うため、ボタンと同じ処理に揃える。
el.editorBody.addEventListener("beforeinput", (e) => {
  if (e.inputType === "historyUndo") {
    e.preventDefault();
    performUndo();
    return;
  }
  if (e.inputType === "historyRedo") {
    e.preventDefault(); // やり直しは未対応
    return;
  }
  if (e.defaultPrevented) return;
  const kind = TYPING_INPUT_KINDS[e.inputType];
  if (kind) noteTypingForUndo(kind);
});

// PCのCtrl+Z(MacはCmd+Z)。ブラウザ標準の取り消し履歴が空だとhistoryUndoが届かない
// ことがあるため、キー操作の時点で「元に戻す」ボタンと同じ処理にする。
el.editorBody.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.isComposing && !e.shiftKey && !e.altKey && (e.key === "z" || e.key === "Z")) {
    e.preventDefault();
    performUndo();
  }
});

// 段落を結合するときの受け入れ先を決め、実際にblockの中身をprevへ移す。
//
// 見出し・コピー範囲の「ラベル部分」(h-mark・cp-target)へ入れてよいのは、
// 移す内容が装飾やプレーンテキストだけのとき(Wordで見出し直後の段落を消すと
// 見出し行に文章が続くのと同じ挙動)に限る。移す内容自体に見出しやコピー範囲が
// 含まれる場合にラベルの中へ入れると、コピー範囲が入れ子になってしまう
// (2026-08-13、Mikoto報告: Enterで段落分けしたコピー範囲をバックスペースで
// 削除すると入れ子構造になる不具合)。この場合は段落(<p>)そのものに連結し、
// 見出し・コピー範囲は兄弟要素として並べる。
function mergeBlocks(prev, block) {
  const blockHasStructuralMark = !!(block.querySelector(".h-mark") || block.querySelector(".cp-wrap"));

  // 見出しの段落には、見出し・コピー範囲を含む段落をつなげない(見出しは段落1つを占める。
  // isolateHeading参照)。以前はコピー範囲の先頭でバックスペースを押すと、コピー範囲が
  // 見出しと同じ段落に入っていた(2026-09-28、Mikoto報告)。文章だけの段落は従来どおり
  // 見出しの中へつながる(Wordで見出しの直後の段落を消したときと同じ)。
  if (blockHasStructuralMark && prev.querySelector(".h-mark")) return;

  // 特例: Enterで段落分けしたコピー範囲(同じcpidの.cp-wrapが前後に分かれている)を
  // バックスペースで結合する場合は、分割前の1つのコピー範囲に戻す。
  const prevWrap = lastElementIfMatches(prev, "cp-wrap");
  const blockWrap = firstElementIfMatches(block, "cp-wrap");
  if (prevWrap && blockWrap && prevWrap.dataset.cpid === blockWrap.dataset.cpid
      && block.children.length === 1 && (block.textContent || "").trim() === blockWrap.textContent.trim()) {
    const prevTarget = prevWrap.querySelector(".cp-target");
    const nextTarget = blockWrap.querySelector(".cp-target");
    trimTrailingLineBreaks(prevTarget);
    const caretOffset = (prevTarget.textContent || "").length;
    trimLeadingLineBreaks(nextTarget);
    // 通常の結合と同じく、区切りはまず詰まった改行にする(2026-09-28、Mikoto要望)
    let joinBr = null;
    if (rangeTextForPosition(rangeOfContents(prevTarget)) !== "") {
      joinBr = document.createElement("br");
      prevTarget.appendChild(joinBr);
    }
    while (nextTarget.firstChild) prevTarget.appendChild(nextTarget.firstChild);
    if (joinBr && !hasLineContentAfter(joinBr, prevTarget)) prevTarget.appendChild(document.createElement("br"));
    // 移ってきた側にボタンがあれば、それを残す(元々あった側のボタンは重複するので消す)
    const newBtn = blockWrap.querySelector(".cp-btn");
    if (newBtn) {
      const oldBtn = prevWrap.querySelector(".cp-btn");
      if (oldBtn) oldBtn.remove();
      prevWrap.appendChild(newBtn);
    }
    ensureBlockHeight(prevTarget);
    block.remove();
    syncCopyWrapChain(prevWrap.dataset.cpid);
    if (joinBr && joinBr.isConnected) placeCaretAfter(joinBr);
    else placeCaretAtOffset(prevTarget, caretOffset);
    return;
  }

  // 通常の結合。移す内容に見出し・コピー範囲が含まれないときだけ、ラベルの中へ入れる。
  const last = prev.lastElementChild;
  const target = !blockHasStructuralMark && last && last.classList
    ? (last.classList.contains("h-mark") ? last
      : last.classList.contains("cp-wrap") ? (last.querySelector(".cp-target") || prev)
      : prev)
    : prev;

  trimTrailingLineBreaks(target);
  const caretOffset = (target.textContent || "").length;
  const isEmpty = (block.textContent || "").trim() === "";

  // 段落の区切りは、まず詰まった改行に変える(Enterの逆。2026-09-28、Mikoto要望:
  // 段落冒頭のバックスペース1回目で改行した状態でつながり、2回目で改行が消えて
  // 文章がつながる)。2回目は段落の途中の改行削除なので、ブラウザ既定の動作に任せる。
  // 見出しの中、見た目がブロックの要素(見出し・コピー範囲)との境目、前の段落が
  // 空の場合は、改行を挟むと空行ができたり見出しの中に改行が入ったりするため、
  // これまでどおり直接つなげる。
  if (useLineBreakOnMerge(prev, target, block)) {
    trimLeadingLineBreaks(block);
    const br = document.createElement("br");
    target.appendChild(br);
    while (block.firstChild) target.appendChild(block.firstChild);
    block.remove();
    // 改行の後ろに何も無いと新しい行が表示されないため、高さ確保の<br>を足す
    // (insertLineBreakAtCaretと同じ理由)
    const tb = closestBlock(br);
    if (tb && !hasLineContentAfter(br, tb)) target.appendChild(document.createElement("br"));
    placeCaretAfter(br);
    return;
  }

  if (!isEmpty) {
    trimLeadingLineBreaks(block);
    while (block.firstChild) target.appendChild(block.firstChild);
  }
  block.remove();
  ensureBlockHeight(target);
  target.normalize();
  placeCaretAtOffset(target, caretOffset);
}

// 段落の結合で、区切りを詰まった改行として残すか(mergeBlocks参照)。
function useLineBreakOnMerge(prev, target, block) {
  const isBlockLike = (n) => !!(n && n.classList && (n.classList.contains("h-mark") || n.classList.contains("cp-wrap")));
  if (isBlockLike(target)) return false;                            // 見出しの中
  if (target === prev && isBlockLike(prev.lastElementChild)) return false; // 前の段落が見出し・コピー範囲で終わる
  if (rangeTextForPosition(rangeOfContents(target)) === "") return false;  // 前の段落が空
  // 後ろの段落が見出し・コピー範囲で始まる
  const first = Array.from(block.childNodes).find((n) => !(n.nodeType === 3 && n.data === "") && n.nodeName !== "BR");
  if (isBlockLike(first)) return false;
  return true;
}

function rangeOfContents(node) {
  const r = document.createRange();
  r.selectNodeContents(node);
  return r;
}

function placeCaretAfter(node) {
  const sel = window.getSelection();
  const caret = document.createRange();
  caret.setStartAfter(node);
  caret.collapse(true);
  sel.removeAllRanges();
  sel.addRange(caret);
}

function lastElementIfMatches(block, className) {
  const last = block.lastElementChild;
  return last && last.classList && last.classList.contains(className) ? last : null;
}

function firstElementIfMatches(block, className) {
  const first = block.firstElementChild;
  return first && first.classList && first.classList.contains(className) ? first : null;
}

function placeCaretAtOffset(container, offset) {
  const restored = offsetsToRange(container, { start: offset, end: offset });
  if (!restored) return;
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(restored);
}

// プレビューは本文を複製して作られるため、同じcpidを持つ要素は編集エリアと
// プレビューの両方に存在しうる。document全体から拾うと同じ範囲を二重に数えて
// しまうので、探索範囲は必ず操作対象のエリア内に限定する
// (2026-08-01、コピー内容が2回繰り返される不具合として発覚。Mikoto報告)。
function copyScopeOf(node) {
  return node.closest("#preview-content") || node.closest("#editor-body") || document;
}

// 複数段落にまたがるコピー範囲は、同じcpidを持つ.cp-wrapが複数存在しうるため、
// 見つかった1つだけでなく同じcpidのものをすべて解除する(2026-07-25、Mikoto報告・修正)。
// applyCopyButtonMarkで0にした<p>の下マージンもここで元に戻す。
function removeCopyButtonMark(wrapperEl) {
  const cpId = wrapperEl.dataset.cpid;
  const wrappers = cpId
    ? Array.from(copyScopeOf(wrapperEl).querySelectorAll(`.cp-wrap[data-cpid="${cpId}"]`))
    : [wrapperEl];
  wrappers.forEach((w) => {
    const target = w.querySelector(".cp-target");
    const parent = w.parentNode;
    if (target) {
      while (target.firstChild) parent.insertBefore(target.firstChild, w);
    }
    w.remove();
    if (parent && parent.style) parent.style.marginBottom = "";
  });
}

// コピペボタンで複数段落をコピーしたときの行の区切り(2026-08-01、Mikoto要望)。
// ココフォリアなどに貼り付けたときの見た目を、ツール上の表示に近づけるため、
// 行の間に空行が入るよう改行2つでつなぐ。
// (本文を手でコピーする場合は逆に改行1つ。上のselectionToPlainText参照)
const COPY_BUTTON_LINE_SEPARATOR = "\n\n";

// コピー範囲1つ分のテキスト。Shift+Enterや、以前のバージョンで作られた文書に残る
// <br>は、textContentでは消えてしまうため改行として扱う(2026-08-01)。
function copyTargetText(target) {
  const clone = target.cloneNode(true);
  clone.querySelectorAll("br").forEach((br) => br.replaceWith(document.createTextNode("\n")));
  return (clone.textContent || "").replace(/\n$/, "");
}

// コピー範囲1つ分をつなげたテキスト。末尾に空行が残っていても持ち出さない。
// 中身の無い段落(空行挿入ボタンで作った空行が残ったものなど)は飛ばし、
// 「段落+空行+段落」も通常の段落どうしと同じく空行1行でつなぐ(2026-09-28、Mikoto要望)。
function copyRangeText(spans) {
  return Array.from(spans).map(copyTargetText).filter((t) => t.trim() !== "")
    .join(COPY_BUTTON_LINE_SEPARATOR).replace(/\s+$/, "");
}

// 編集画面のコピーボタンを押しても、本文のカーソル・フォーカスを動かさない(2026-11-25、
// Mikoto報告: 編集画面でコピーボタンを押すと、カーソルの位置までスクロールしてしまう
// ときがある)。ボタンは本文(contenteditable)の中にあるため、押すと本文にフォーカスが
// 戻り、以前のカーソル位置が画面に入るようブラウザがスクロールしていたと判断した
// (推測。iPhone実機では未確認)。リボンのボタンと同じく、mousedownの既定動作を止める
// (touchstartは止めない。範囲選択・スクロールに影響するため)。
el.editorBody.addEventListener("mousedown", (e) => {
  if (e.target.closest && e.target.closest(".cp-btn")) e.preventDefault();
});

// コピペボタンのクリックはエディタ・プレビューどちらでも動作させる(委譲リスナー)。
// 複数段落にまたがる範囲は、同じcpidを持つ.cp-targetが複数あるため、すべて連結する。
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".cp-btn");
  if (!btn) return;
  let text;
  if (btn.dataset.copyText !== undefined) {
    text = btn.dataset.copyText;
  } else {
    const spans = copyScopeOf(btn).querySelectorAll(`.cp-target[data-cpid="${btn.dataset.cpid}"]`);
    text = copyRangeText(spans);
  }
  copyTextToClipboard(text);
});

/* ============================================================
 * 内部リンク(5.13)
 * 見出し・NPCカードへのリンクを手動で設定できる機能(自動検出は行わない)。
 * ミニツールバーの「リンク」から、選択範囲のリンク先を見出し・NPC一覧から選ぶ
 * ピッカーを開き、選んだ時点で選択範囲を<a class="int-link">で包む。
 * ========================================================== */

let pendingLinkRange = null;

function openLinkPicker(range) {
  pendingLinkRange = range;
  renderLinkPickerBody();
  el.linkPicker.hidden = false;
  el.linkPickerBackdrop.hidden = false;
}

function closeLinkPicker() {
  pendingLinkRange = null;
  el.linkPicker.hidden = true;
  el.linkPickerBackdrop.hidden = true;
}

el.btnLinkPickerClose.addEventListener("click", closeLinkPicker);
el.linkPickerBackdrop.addEventListener("click", closeLinkPicker);

function renderLinkPickerBody() {
  const body = el.linkPickerBody;
  body.innerHTML = "";

  const headingSection = document.createElement("div");
  headingSection.className = "link-picker__section";
  const headingTitle = document.createElement("div");
  headingTitle.className = "link-picker__section-title";
  headingTitle.textContent = "見出し";
  headingSection.appendChild(headingTitle);

  const headings = getHeadingMarks();
  if (headings.length === 0) {
    const p = document.createElement("p");
    p.className = "outline-empty";
    p.textContent = "見出しがありません。";
    headingSection.appendChild(p);
  } else {
    headings.forEach((markEl) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "link-picker__item";
      const level = parseInt(markEl.dataset.level || "1", 10);
      btn.style.paddingLeft = 8 + (level - 1) * 14 + "px";
      btn.textContent = headingLabelText(markEl);
      btn.addEventListener("click", () => {
        applyLinkMark(pendingLinkRange, "heading", markEl.dataset.hid);
        closeLinkPicker();
      });
      headingSection.appendChild(btn);
    });
  }
  body.appendChild(headingSection);

  const npcSection = document.createElement("div");
  npcSection.className = "link-picker__section";
  const npcTitle = document.createElement("div");
  npcTitle.className = "link-picker__section-title";
  npcTitle.textContent = "NPCカード";
  npcSection.appendChild(npcTitle);

  if (state.npcs.length === 0) {
    const p = document.createElement("p");
    p.className = "outline-empty";
    p.textContent = "登録されたNPCがいません。";
    npcSection.appendChild(p);
  } else {
    state.npcs.forEach((npc) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "link-picker__item";
      btn.textContent = npc.name || "(名前未設定)";
      btn.addEventListener("click", () => {
        applyLinkMark(pendingLinkRange, "npc", npc.id);
        closeLinkPicker();
      });
      npcSection.appendChild(btn);
    });
  }
  body.appendChild(npcSection);
}

function applyLinkMark(range, linkType, targetId) {
  if (!range) return;
  pushUndoSnapshot();
  const a = document.createElement("a");
  a.className = "int-link";
  a.href = "#" + targetId;
  a.dataset.linkType = linkType;
  a.dataset.target = targetId;
  a.appendChild(range.extractContents());
  range.insertNode(a);
  scheduleAutoRender();
}

// 内部リンクのクリックは、編集モードでは何もしない(誤操作・カーソル移動との
// 競合を避けるため、Mikoto確認済み)。プレビューモードでのみジャンプする。
document.addEventListener("click", (e) => {
  const link = e.target.closest(".int-link");
  if (!link) return;
  e.preventDefault();
  if (state.mode !== "preview") return;
  if (link.dataset.linkType === "heading") {
    jumpToHeading(link.dataset.target);
  } else if (link.dataset.linkType === "npc") {
    jumpToNpc(link.dataset.target);
  }
});

// NPCカードへジャンプする。目次と同じく、画面幅900px以上では常時表示の
// インラインパネル、それ未満ではハンバーガードロワーにNPCカードがある(5.2・5.9参照)。
function jumpToNpc(npcId) {
  const inlineVisible = getComputedStyle(el.tocPanelInline).display !== "none";
  if (inlineVisible) {
    scrollToNpcCardIn(el.npcCardsInline, npcId);
  } else {
    openSidebar();
    scrollToNpcCardIn(el.sidebarBody, npcId);
  }
}

function scrollToNpcCardIn(container, npcId) {
  if (!container) return;
  const card = container.querySelector(`[data-npc-id="${npcId}"]`);
  if (!card) return;
  card.scrollIntoView({ behavior: "smooth", block: "start" });
  card.classList.add("npc-card--highlight");
  setTimeout(() => card.classList.remove("npc-card--highlight"), 1500);
}

/* ============================================================
 * クリップボードコピー(iOS Safari実機検証で確認済みの方式)
 * ========================================================== */

let toastTimer = null;

// コピー成否をトースト通知で表示する(2026-07-23、Mikoto要望)
function showToast(message, isError) {
  el.toast.textContent = message;
  el.toast.classList.toggle("is-error", !!isError);
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.hidden = true;
  }, 2000);
}

function copyTextToClipboard(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(
      () => showToast("コピーしました"),
      () => fallbackCopy(text)
    );
  } else {
    fallbackCopy(text);
  }
}

function fallbackCopy(text) {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    if (ok) {
      showToast("コピーしました");
    } else {
      showToast("コピーに失敗しました", true);
    }
  } catch (e) {
    console.error("コピーに失敗しました", e);
    showToast("コピーに失敗しました", true);
  }
}

/* ============================================================
 * 見出し一覧の取得(5.5・5.9共通)
 * ========================================================== */

function getHeadingMarks() {
  return Array.from(el.editorBody.querySelectorAll(".h-mark"));
}

function getHeadingParagraph(markEl) {
  let n = markEl;
  while (n.parentElement !== el.editorBody && n.parentElement) {
    n = n.parentElement;
  }
  return n;
}

// 見出しレベルを編集タブ上でも見た目でわかるように、見出し段落だけでなく
// 次の見出しが現れるまでの本文段落にも同じインデントを付ける(2026-07-23、Mikoto要望)。
function updateHeadingIndent(markEl) {
  const level = parseInt(markEl.dataset.level || "1", 10);
  const marginPx = level > 1 ? (level - 1) * 20 + "px" : "";
  getSectionParagraphs(markEl).forEach((p) => {
    if (p && p.style) p.style.marginLeft = marginPx;
  });
}

function syncAllHeadingIndents() {
  getHeadingMarks().forEach((markEl) => updateHeadingIndent(markEl));
}

function getSectionParagraphs(markEl) {
  const marks = getHeadingMarks();
  const idx = marks.indexOf(markEl);
  const startP = getHeadingParagraph(markEl);
  const nextMark = marks[idx + 1];
  const endP = nextMark ? getHeadingParagraph(nextMark) : null;
  const result = [];
  let node = startP;
  while (node && node !== endP) {
    result.push(node);
    node = node.nextSibling;
  }
  return result;
}

/* ============================================================
 * アウトラインビュー(5.5)
 * ========================================================== */

// 現在「上へ/下へ/上位/下位」ボタンを展開表示中の見出し(hid)。なければnull。
// 編集タブの視認性向上のため、通常は折りたたんでおき、編集中の見出しだけ展開する
// (5.5、2026-07-24、Mikoto要望)。見出しの解除・本文ごと削除は、ミニツールバーで
// 同じ範囲を選び直して「見出し」ボタンを再度押すことで行う(applyMarkToSelection参照)。
let outlineOpenHid = null;

function renderOutlineView(container) {
  container.classList.remove("toc-list");
  container.innerHTML = "";
  const marks = getHeadingMarks();

  if (marks.length === 0) {
    const p = document.createElement("p");
    p.className = "outline-empty";
    p.textContent = "まだ見出しが設定されていません。本文を選択し、ミニツールバーの「見出し」で設定してください。";
    container.appendChild(p);
    return;
  }

  const list = document.createElement("div");
  list.className = "outline-list";

  marks.forEach((markEl, index) => {
    const item = document.createElement("div");
    item.className = "outline-item";

    const row = document.createElement("div");
    row.className = "outline-item__row";

    // 編集欄の開閉トグルは行の左端に、背景なしの開閉マークとして置き、右端の
    // ジャンプボタン(アクセント色)と位置・見た目の両方で見分けられるようにする
    // (2026-12-04、Mikoto要望。以前は両方とも右端に同じ灰色ボタンで並んでいた)。
    const isOpen = outlineOpenHid === markEl.dataset.hid;
    const toggleTitle = isOpen ? "編集欄を閉じる" : "並び替え・階層を編集";
    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "outline-item__toggle";
    toggleBtn.textContent = isOpen ? "▾" : "▸";
    toggleBtn.title = toggleTitle;
    toggleBtn.setAttribute("aria-label", toggleTitle);
    toggleBtn.setAttribute("aria-expanded", isOpen ? "true" : "false");
    toggleBtn.addEventListener("click", () => {
      outlineOpenHid = isOpen ? null : markEl.dataset.hid;
      renderOutlineView(container);
    });
    row.appendChild(toggleBtn);

    const levelLabel = document.createElement("span");
    levelLabel.className = "outline-item__level";
    levelLabel.textContent = "Lv" + (markEl.dataset.level || "1");
    row.appendChild(levelLabel);

    const textInput = document.createElement("input");
    textInput.type = "text";
    textInput.className = "outline-item__text";
    textInput.value = headingLabelText(markEl);
    textInput.addEventListener("change", () => {
      pushUndoSnapshot();
      setHeadingLabelText(markEl, textInput.value);
      scheduleAutoRender();
    });
    row.appendChild(textInput);

    // 編集タブでも見出し化した場所へジャンプできるようにする(2026-09-18、Mikoto要望)。
    // プレビューモードの目次と同じ考え方だが、編集中の本文はcontenteditableのため、
    // ジャンプはメニュー内のこのボタンからのみ行い、本文中の見出しクリックとは
    // 競合させない。
    const jumpBtn = document.createElement("button");
    jumpBtn.type = "button";
    jumpBtn.className = "outline-item__jump";
    jumpBtn.textContent = "→";
    jumpBtn.title = "この見出しの位置へジャンプ";
    jumpBtn.setAttribute("aria-label", "この見出しの位置へジャンプ");
    jumpBtn.addEventListener("click", () => {
      jumpToHeadingInEditor(markEl.dataset.hid);
      closeSidebar();
    });
    row.appendChild(jumpBtn);

    item.appendChild(row);

    if (isOpen) {
      const actions = document.createElement("div");
      actions.className = "outline-item__actions";

      actions.appendChild(makeOutlineActionBtn("▲", "上へ移動", index > 0, () => {
        pushUndoSnapshot();
        moveHeadingUp(markEl);
        renderOutlineView(container);
        scheduleAutoRender();
      }));
      actions.appendChild(makeOutlineActionBtn("▼", "下へ移動", index < marks.length - 1, () => {
        pushUndoSnapshot();
        moveHeadingDown(markEl);
        renderOutlineView(container);
        scheduleAutoRender();
      }));
      actions.appendChild(makeOutlineActionBtn("◀", "上位階層にする", true, () => {
        pushUndoSnapshot();
        markEl.dataset.level = String(clampLevel(parseInt(markEl.dataset.level || "1", 10) - 1));
        updateHeadingIndent(markEl);
        renderOutlineView(container);
        scheduleAutoRender();
      }));
      actions.appendChild(makeOutlineActionBtn("▶", "下位階層にする", true, () => {
        pushUndoSnapshot();
        markEl.dataset.level = String(clampLevel(parseInt(markEl.dataset.level || "1", 10) + 1));
        updateHeadingIndent(markEl);
        renderOutlineView(container);
        scheduleAutoRender();
      }));

      item.appendChild(actions);
    }

    list.appendChild(item);
  });

  container.appendChild(list);
}

function makeOutlineBtn(label, enabled, onClick) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn btn--secondary btn--small";
  btn.textContent = label;
  btn.disabled = !enabled;
  btn.addEventListener("click", onClick);
  return btn;
}

// 上へ/下へ/上位/下位の4ボタンを1行に収めるため、矢印記号のみを表示し、
// 説明はtitle(長押し・ホバーで表示)に持たせる(5章UI要望、2026-07-24)。
function makeOutlineActionBtn(label, title, enabled, onClick) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn btn--secondary outline-item__action-btn";
  btn.textContent = label;
  btn.title = title;
  btn.setAttribute("aria-label", title);
  btn.disabled = !enabled;
  btn.addEventListener("click", onClick);
  return btn;
}

function moveHeadingUp(markEl) {
  const marks = getHeadingMarks();
  const idx = marks.indexOf(markEl);
  if (idx <= 0) return;
  const prevP = getHeadingParagraph(marks[idx - 1]);
  const paragraphs = getSectionParagraphs(markEl);
  paragraphs.forEach((p) => prevP.parentNode.insertBefore(p, prevP));
}

function moveHeadingDown(markEl) {
  const marks = getHeadingMarks();
  const idx = marks.indexOf(markEl);
  if (idx === -1 || idx >= marks.length - 1) return;
  const nextParagraphs = getSectionParagraphs(marks[idx + 1]);
  const insertBefore = nextParagraphs.length
    ? nextParagraphs[nextParagraphs.length - 1].nextSibling
    : null;
  const paragraphs = getSectionParagraphs(markEl);
  paragraphs.forEach((p) => el.editorBody.insertBefore(p, insertBefore));
}

/* ============================================================
 * NPC管理(5.10、編集モード)
 * 能力値・ステータス・技能(チャットパレット用)は、いずれも作品ごとの表記差が
 * 大きく自動抽出は行わない方針(5.10参照)のため、行の追加・削除ができる
 * 可変長リストとして手動入力する。アウトラインビュー(renderOutlineView)と
 * 同じ「一覧+ボタンで編集」の考え方を踏襲している。
 * ========================================================== */

let npcOpenId = null; // 現在展開中のNPC編集フォーム(なければnull)

function createEmptyNpc() {
  return {
    id: uid("npc"),
    name: "",
    profile: "",
    commandPrefix: "CCB", // 判定コマンドの6版(CCB)/7版(CC)。技能の自動抽出でのみ使う(5.11)
    params: [], // 能力値: [{label, value}]
    status: [], // ステータス: [{label, value, max}]
    skills: [], // 技能・チャットパレット行: [{command, label}]
  };
}

/* ============================================================
 * 選択範囲からのNPC半自動抽出(5.10、2026-07-24追加)
 * 見出し(5.4)は作品ごとに書式が違いすぎて自動検出を断念した経緯があるが、
 * NPCステータス欄はSTR/CON等の決まった略語や判定コマンドの書式に一定の
 * 規則性があるとMikotoから実例つきで指摘があったため、「まず自動抽出を試み、
 * 結果は原文とあわせて必ず手動修正できる」方式で導入する。
 * ========================================================== */

const NPC_PARAM_LABELS = ["STR", "CON", "POW", "DEX", "APP", "SIZ", "INT", "EDU"];
const NPC_STATUS_NUMERIC_LABELS = ["HP", "MP", "SAN", "耐久力", "正気度", "装甲", "BLD", "MOV"];

// 全角数字を半角に変換する(「２５」→「25」)。
function normalizeDigits(str) {
  return str.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

// テキスト全体から「ラベル+数値」のペアを走査する。区切りが「：」「:」「半角スペース」
// 「区切りなし」のいずれでも拾えるよう、区切り文字はすべて任意(0文字含む)にしている。
function extractStatValues(text, labels, valuePattern) {
  const regex = new RegExp("(" + labels.join("|") + ")[：:]?\\s*(" + valuePattern + ")", "gi");
  const results = [];
  let m;
  while ((m = regex.exec(text)) !== null) {
    results.push({ label: m[1], value: normalizeDigits(m[2]), max: "" });
  }
  return results;
}

// 行の先頭トークンが判定コマンド(CCB<=/CC<=を含む)か、素のダイス表記(1d3+1d4など)かを判定する。
// 「sCCB<=87」のように前置文字が付く独自表記もそのまま拾えるよう、行頭一致ではなく部分一致にする。
function isSkillCommandToken(token) {
  return /(CCB|CC)<=/i.test(token) || /^[0-9０-９]+[dD][0-9０-９]+/.test(token);
}

// 技能名+数値のあとに続く文言からダイス表記だけを探して取り出す(完全一致ではなく検索なので、
// 「1d10(故障ナンバー00)　１R１回攻撃」のような余分な文言が混ざっていても、そこだけ正しく拾える)。
// 「1d3+1d4」のような複合ダイス表記も1つのダイス表記として続けて拾えるようにしている。
const DICE_TOKEN_REGEX = /[0-9０-９]+[dD][0-9０-９]+(?:[+\-][0-9０-９]+(?:[dD][0-9０-９]+)?)*/;

// 技能・チャットパレット行を抽出する。
// - 「CCB<=50 【こぶし（パンチ）】」のように判定コマンドで始まる行は、そのままコマンド+ラベルとして採用する
//   (ラベル側にダメージ表記まで続いていても、誤って分割せずそのままラベルに残す)。
// - 「回避：26％」「回避　32％」「＜回避＞32」のように判定コマンドが書かれていない行は、NPCごとに
//   手動設定したcommandPrefix(CCB=6版/CC=7版、Mikoto確認済み: バージョン判定は自動化せず手動設定に
//   委ねる方針)を使ってコマンドを組み立てる。数値の後にダイス表記が続く場合は、それを「ダメージ判定」
//   ラベルの別行として追加する(実例のチャットパレット記法で「1d3+1D4 【ダメージ判定】」という表記が
//   繰り返し使われていたのに合わせた)。
// - 「名詞＋パーセンテージ」表記(区切りは「：」「:」半角/全角スペース・区切りなしのいずれでもよい)を
//   本ツールが確実に認識する基準形とし、この形式に当てはまるようユーザー側で本文を調整する運用とする
//   (2026-07-25、Mikoto確認済み。他の表記ゆれをすべて自動対応することは目指さない)。
// - 本文中に「【チャットパレット】」「技能」の見出し行がある場合、そこより前の地の文の技能表記
//   (％表記・＜＞表記など)は同じ技能をすでに完成形で書いた重複であることが多いため無視し、
//   見出し以降の行だけを対象にする(実例で、地の文の「回避：26％」等とチャットパレット欄の
//   「CCB<=26 【回避】」が両方存在していた)。
function extractSkillLines(lines, commandPrefix) {
  const markerIndex = lines.findIndex((line) => {
    const t = line.replace(/\s/g, "");
    return t === "【チャットパレット】" || t === "技能";
  });
  const targetLines = markerIndex >= 0 ? lines.slice(markerIndex + 1) : lines;

  const angleLineRegex = /^[＜<](.+?)[＞>]\s*([0-9０-９]+)(?:\s+(.*))?$/;
  const skills = [];

  function pushSynthesized(name, percentage, trailing) {
    skills.push({ command: `${commandPrefix}<=${normalizeDigits(percentage)}`, label: name.trim() });
    if (trailing) {
      const diceMatch = trailing.match(DICE_TOKEN_REGEX);
      if (diceMatch) skills.push({ command: diceMatch[0], label: "ダメージ判定" });
    }
  }

  targetLines.forEach((line) => {
    const firstToken = line.split(/\s+/)[0] || "";
    if (isSkillCommandToken(firstToken)) {
      const label = line.slice(firstToken.length).trim().replace(/^【/, "").replace(/】$/, "");
      skills.push({ command: firstToken, label });
      return;
    }
    const percentSkills = extractPercentSkillsFromLine(line);
    if (percentSkills.length > 0) {
      percentSkills.forEach((s) => pushSynthesized(s.name, s.percentage, s.trailing));
      return;
    }
    const m = line.match(angleLineRegex);
    if (m) {
      pushSynthesized(m[1], m[2], m[3]);
      return;
    }
  });
  return skills;
}

// 「名詞＋パーセンテージ」表記を1行の中から拾い出す(2026-07-25にMikotoと確認した基準形)。
//
// 当初は行全体に完全一致させる正規表現(/^(.+?)[：:\s]*([0-9０-９]+)％(?:\s+(\S.*))?$/)を
// 使っていたが、基準形どおりに書いていても認識されないケースがあるとの報告(2026-07-27、
// Mikoto)を受けて調査したところ、以下の4点が原因と判明したため、行全体への一致をやめ、
// 「数値＋％」のトークンを行内から走査して拾う方式に変更した。
//   1. 半角の「%」がまったく認識されなかった(全角の「％」しか許容していなかった)。
//      PDF・TXTのシナリオでは半角「%」も普通に使われるため、これが主因。
//   2. 数値と％の間に空白があると認識されなかった(例:「回避 32 ％」)。
//   3. ％の直後に空白なしで文字が続くと行全体が不一致になった(例:「回避 32％。」のように
//      句読点や閉じ括弧が付いている場合)。
//   4. 1行に複数の技能が並んでいると先頭の1件しか拾えなかった(例:「目星 25％ 聞き耳 30％」)。
//      PDFからの抽出で複数行が1行にまとまってしまう場合に該当する。
//
// 技能名は「直前の技能(または行頭)からその数値までの間のテキスト」とし、区切り文字を除去した
// ものを採用する。技能名自体に数字は含まれない前提で、名前の中に数字が残る場合(例:「STR 10
// 幸運 50%」のように同じ行に別のステータスが並んでいる場合)は、最後の数字より後ろだけを
// 技能名として扱う。
function extractPercentSkillsFromLine(line) {
  const tokenRegex = /([0-9０-９]+)\s*[%％]/g;
  const matches = [];
  let m;
  while ((m = tokenRegex.exec(line))) {
    matches.push({ percentage: m[1], start: m.index, end: tokenRegex.lastIndex });
  }

  const results = [];
  matches.forEach((match, i) => {
    const prevEnd = i === 0 ? 0 : matches[i - 1].end;
    let name = line.slice(prevEnd, match.start);
    // 名前の中に数字が残っている場合は、直前に別のステータス表記が並んでいるとみなし、
    // 最後の数字より後ろだけを技能名として扱う。
    const lastDigit = name.search(/[0-9０-９](?![\s\S]*[0-9０-９])/);
    if (lastDigit >= 0) name = name.slice(lastDigit + 1);
    // 区切り(コロン・スペース)や、前の技能から続く句読点・記号を落とす。
    name = name.replace(/^[\s、,。・／\/|｜]+/, "").replace(/[：:\s]+$/, "").trim();
    if (!name) return;
    // ダメージ表記(1d3+1D4など)を探す範囲は、この技能の直後から次の技能の手前まで。
    const trailing = line.slice(match.end, i + 1 < matches.length ? matches[i + 1].start : line.length);
    results.push({ name, percentage: match.percentage, trailing });
  });
  return results;
}

// 選択範囲の生テキストからNPCカードを組み立てる。抽出結果に関わらず、選択範囲の全文を
// 必ずプロフィール欄にも残す(自動抽出が外れても情報が消えないための安全策)。
function extractNpcFromText(rawText) {
  const npc = createEmptyNpc();
  npc.profile = rawText.trim();

  const lines = rawText.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  if (lines.length > 0) {
    // 先頭の「**」(Markdown太字)や「〇」等の箇条書き記号だけを除去する(それ以上の区切り推測はしない)。
    npc.name = lines[0].replace(/^[\*〇○●■□◆・]+/, "").replace(/\*+$/, "").trim();
  }

  npc.params = extractStatValues(rawText, NPC_PARAM_LABELS, "[0-9０-９]+");
  // 「装甲：なし」のように数値を持たないステータス表記もそのままカードには残す
  // (ただしCCFOLIA駒出力のstatusは数値必須のため、buildCcfoliaJson側で除外する)。
  const statusNumeric = extractStatValues(rawText, NPC_STATUS_NUMERIC_LABELS, "[0-9０-９]+|なし");
  const dbValues = extractStatValues(rawText, ["DB"], "[+\\-]?[0-9０-９]+(?:[dD][0-9０-９]+)?");
  npc.status = statusNumeric.concat(dbValues);

  npc.skills = extractSkillLines(lines, npc.commandPrefix);

  return npc;
}

function createNpcFromRange(range) {
  const rawText = getRawTextFromRange(range);
  const npc = extractNpcFromText(rawText);
  state.npcs.push(npc);
  npcOpenId = npc.id;
  openSidebar();
}

function renderNpcManageView(container) {
  container.innerHTML = "";

  const list = document.createElement("div");
  list.className = "outline-list";

  if (state.npcs.length === 0) {
    const p = document.createElement("p");
    p.className = "outline-empty";
    p.textContent = "まだNPCが登録されていません。";
    list.appendChild(p);
  }

  state.npcs.forEach((npc) => {
    const item = document.createElement("div");
    item.className = "outline-item";

    const row = document.createElement("div");
    row.className = "outline-item__row";

    const levelLabel = document.createElement("span");
    levelLabel.className = "outline-item__level";
    levelLabel.textContent = "NPC";
    row.appendChild(levelLabel);

    const nameDisplay = document.createElement("span");
    nameDisplay.className = "outline-item__text";
    nameDisplay.style.background = "none";
    nameDisplay.style.border = "none";
    nameDisplay.textContent = npc.name || "(名前未設定)";
    row.appendChild(nameDisplay);

    item.appendChild(row);

    const actions = document.createElement("div");
    actions.className = "outline-item__actions";

    const isOpen = npcOpenId === npc.id;
    actions.appendChild(makeOutlineBtn(isOpen ? "閉じる" : "編集", true, () => {
      npcOpenId = isOpen ? null : npc.id;
      renderNpcManageView(container);
    }));
    const delBtn = makeOutlineBtn("削除", true, () => {
      if (!confirm(`NPC「${npc.name || "(名前未設定)"}」を削除します。よろしいですか？`)) return;
      pushUndoSnapshot();
      state.npcs = state.npcs.filter((n) => n.id !== npc.id);
      if (npcOpenId === npc.id) npcOpenId = null;
      renderNpcManageView(container);
    });
    delBtn.classList.add("btn--danger");
    actions.appendChild(delBtn);

    item.appendChild(actions);

    if (isOpen) {
      item.appendChild(buildNpcEditForm(npc, () => renderNpcManageView(container)));
    }

    list.appendChild(item);
  });

  container.appendChild(list);

  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.className = "btn btn--primary btn--block btn--small";
  addBtn.style.marginTop = "10px";
  addBtn.textContent = "＋ NPCを追加";
  addBtn.addEventListener("click", () => {
    pushUndoSnapshot();
    const npc = createEmptyNpc();
    state.npcs.push(npc);
    npcOpenId = npc.id;
    renderNpcManageView(container);
  });
  container.appendChild(addBtn);
}

function buildNpcEditForm(npc, rerender) {
  const form = document.createElement("div");
  form.className = "npc-edit-form";

  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.className = "npc-edit-form__input";
  nameInput.placeholder = "NPC名";
  nameInput.value = npc.name;
  nameInput.addEventListener("input", () => { npc.name = nameInput.value; });
  nameInput.addEventListener("change", rerender); // 一覧側の表示名を更新する
  form.appendChild(npcLabeledField("名前", nameInput));

  const profileInput = document.createElement("textarea");
  profileInput.className = "npc-edit-form__textarea";
  profileInput.placeholder = "プロフィール文";
  profileInput.rows = 3;
  profileInput.value = npc.profile;
  profileInput.addEventListener("input", () => { npc.profile = profileInput.value; });
  form.appendChild(npcLabeledField("プロフィール", profileInput));

  const prefixSelect = document.createElement("select");
  prefixSelect.className = "npc-edit-form__input";
  [["CCB", "CCB(6版)"], ["CC", "CC(7版)"]].forEach(([value, label]) => {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    if (npc.commandPrefix === value) opt.selected = true;
    prefixSelect.appendChild(opt);
  });
  prefixSelect.addEventListener("change", () => {
    const newPrefix = prefixSelect.value;
    npc.commandPrefix = newPrefix;
    // 既にCCB<=/CC<=形式で入っている技能行は、新しい版に合わせてコマンドを置き換える
    // (「sCCB<=95」のような独自表記や、ダイス表記だけの行は対象外のまま残す)。
    npc.skills.forEach((row) => {
      if (/^(CCB|CC)<=/i.test(row.command || "")) {
        row.command = row.command.replace(/^(CCB|CC)/i, newPrefix);
      }
    });
    rerender();
  });
  form.appendChild(npcLabeledField("判定コマンド(「回避：26％」等の自動抽出で使用)", prefixSelect));

  form.appendChild(buildNpcRowsField(npc, "params", "能力値", [
    { key: "label", placeholder: "STR" },
    { key: "value", placeholder: "10" },
  ], rerender));

  form.appendChild(buildNpcRowsField(npc, "status", "ステータス(HP・SANなど)", [
    { key: "label", placeholder: "HP" },
    { key: "value", placeholder: "10" },
    { key: "max", placeholder: "最大値(任意)" },
  ], rerender));

  form.appendChild(buildNpcRowsField(npc, "skills", "技能・チャットパレット", [
    { key: "command", placeholder: "CCB<=70" },
    { key: "label", placeholder: "目星" },
  ], rerender));

  return form;
}

function npcLabeledField(labelText, inputEl) {
  const wrap = document.createElement("div");
  wrap.className = "npc-edit-form__field";
  const label = document.createElement("label");
  label.className = "npc-edit-form__label";
  label.textContent = labelText;
  wrap.appendChild(label);
  wrap.appendChild(inputEl);
  return wrap;
}

function buildNpcRowsField(npc, key, title, fields, rerender) {
  const wrap = document.createElement("div");
  wrap.className = "npc-edit-form__field";

  const label = document.createElement("div");
  label.className = "npc-edit-form__label";
  label.textContent = title;
  wrap.appendChild(label);

  npc[key].forEach((row) => {
    const rowEl = document.createElement("div");
    rowEl.className = "npc-row";
    fields.forEach((f) => {
      const input = document.createElement("input");
      input.type = "text";
      input.className = "npc-row__input";
      input.placeholder = f.placeholder;
      input.value = row[f.key] || "";
      input.addEventListener("input", () => { row[f.key] = input.value; });
      rowEl.appendChild(input);
    });
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "icon-btn npc-row__del";
    delBtn.textContent = "×";
    delBtn.addEventListener("click", () => {
      npc[key] = npc[key].filter((r) => r !== row);
      rerender();
    });
    rowEl.appendChild(delBtn);
    wrap.appendChild(rowEl);
  });

  const addRowBtn = document.createElement("button");
  addRowBtn.type = "button";
  addRowBtn.className = "btn btn--secondary btn--small";
  addRowBtn.textContent = "＋ 行を追加";
  addRowBtn.addEventListener("click", () => {
    const newRow = {};
    fields.forEach((f) => { newRow[f.key] = ""; });
    npc[key].push(newRow);
    rerender();
  });
  wrap.appendChild(addRowBtn);

  return wrap;
}

/* ============================================================
 * 目次(5.9)
 * ========================================================== */

function renderTocList(container) {
  container.classList.add("toc-list");
  container.innerHTML = "";
  const marks = getHeadingMarks();
  if (marks.length === 0) {
    const p = document.createElement("p");
    p.className = "outline-empty";
    p.textContent = "見出しがありません。";
    container.appendChild(p);
    return;
  }
  marks.forEach((markEl) => {
    const a = document.createElement("a");
    a.href = "#" + markEl.dataset.hid;
    const level = parseInt(markEl.dataset.level || "1", 10);
    a.style.paddingLeft = (level - 1) * 14 + "px";
    a.textContent = headingLabelText(markEl);
    a.addEventListener("click", (e) => {
      e.preventDefault();
      jumpToHeading(markEl.dataset.hid);
      closeSidebar();
    });
    container.appendChild(a);
  });
}

function jumpToHeading(id) {
  const target = document.getElementById(id);
  if (!target) return;
  let d = target.tagName === "DETAILS" ? target : target.closest("details");
  while (d) {
    d.open = true;
    d = d.parentElement ? d.parentElement.closest("details") : null;
  }
  scrollToBelowChrome(target);
}
window.jumpToHeading = jumpToHeading;

// 要素を、上部に固定したヘッダー・リボン・検索バー(.app-chrome)のすぐ下に来るように
// スクロールする。scrollIntoView({block: "start"})だと画面の一番上に合わせるため、
// 見出しが固定部分の裏に隠れ、その下の本文から見えているように見えていた
// (2026-12-04、Mikoto報告)。
function scrollToBelowChrome(target) {
  const chrome = document.getElementById("app-chrome");
  const chromeHeight = chrome ? chrome.getBoundingClientRect().height : 0;
  const GAP_PX = 8; // 固定部分と見出しの間に少しだけ余白を空ける
  const top = target.getBoundingClientRect().top + window.scrollY - chromeHeight - GAP_PX;
  window.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
}

// 編集タブ用のジャンプ(アウトラインビュー参照)。編集中の本文は折りたたみ構造を
// 持たず(トグルの木構造はbuildToggleTreeで書き出し・プレビュー用に組み立てるだけ)、
// 見出しにも実DOMのidは振っていないため、jumpToHeadingとは別に、data-hidを
// 手がかりに見出し段落を探して合わせる。
function jumpToHeadingInEditor(hid) {
  const markEl = getHeadingMarks().find((m) => m.dataset.hid === hid);
  if (!markEl) return;
  const block = getHeadingParagraph(markEl);
  scrollToBelowChrome(block || markEl);
}

/* ============================================================
 * NPCカード表示(5.10・5.11、プレビューモード)
 * チャットパレット・ココフォリアJSON文字列の組み立ては、書き出しHTML側の
 * buildNpcCardsHtml(文字列版)とも共用する純粋関数として用意している。
 * ========================================================== */

function renderNpcCardView(container) {
  container.innerHTML = "";
  if (state.npcs.length === 0) {
    const p = document.createElement("p");
    p.className = "outline-empty";
    p.textContent = "登録されたNPCがありません。";
    container.appendChild(p);
    return;
  }
  state.npcs.forEach((npc) => container.appendChild(buildNpcCardEl(npc)));
}

function buildNpcCardEl(npc) {
  const card = document.createElement("div");
  card.className = "npc-card";
  card.dataset.npcId = npc.id; // 内部リンク(5.13)からのジャンプ先として使う

  const name = document.createElement("div");
  name.className = "npc-card__name";
  name.textContent = npc.name || "(名前未設定)";
  card.appendChild(name);

  if (npc.profile) {
    const profile = document.createElement("p");
    profile.className = "npc-card__profile";
    profile.textContent = npc.profile;
    card.appendChild(profile);
  }

  if (npc.params.length > 0) card.appendChild(buildNpcStatTableEl("能力値", npc.params, false));
  if (npc.status.length > 0) card.appendChild(buildNpcStatTableEl("ステータス", npc.status, true));

  if (npc.skills.length > 0) {
    const skillsTitle = document.createElement("div");
    skillsTitle.className = "npc-card__section-title";
    skillsTitle.textContent = "技能・チャットパレット";
    card.appendChild(skillsTitle);

    const skillsList = document.createElement("div");
    skillsList.className = "npc-card__skills";
    npc.skills.forEach((s) => {
      const line = formatSkillLine(s);
      if (!line) return;
      const lineEl = document.createElement("div");
      lineEl.className = "npc-card__skill-line";
      lineEl.textContent = line;
      skillsList.appendChild(lineEl);
    });
    card.appendChild(skillsList);
  }

  const actions = document.createElement("div");
  actions.className = "npc-card__actions";

  const copyPaletteBtn = document.createElement("button");
  copyPaletteBtn.type = "button";
  copyPaletteBtn.className = "btn btn--secondary btn--small cp-btn";
  copyPaletteBtn.textContent = "📋 チャットパレットをコピー";
  copyPaletteBtn.dataset.copyText = buildChatPaletteText(npc);
  actions.appendChild(copyPaletteBtn);

  const copyJsonBtn = document.createElement("button");
  copyJsonBtn.type = "button";
  copyJsonBtn.className = "btn btn--secondary btn--small cp-btn";
  copyJsonBtn.textContent = "📋 ココフォリア駒出力";
  copyJsonBtn.dataset.copyText = buildCcfoliaJson(npc);
  actions.appendChild(copyJsonBtn);

  card.appendChild(actions);
  return card;
}

function buildNpcStatTableEl(title, rows, withMax) {
  const wrap = document.createElement("div");
  wrap.className = "npc-card__section";
  const t = document.createElement("div");
  t.className = "npc-card__section-title";
  t.textContent = title;
  wrap.appendChild(t);
  const grid = document.createElement("div");
  grid.className = "npc-card__stat-grid";
  rows.forEach((r) => {
    const cell = document.createElement("div");
    cell.className = "npc-card__stat-cell";
    cell.textContent = `${r.label || ""}: ${formatStatValue(r, withMax)}`;
    grid.appendChild(cell);
  });
  wrap.appendChild(grid);
  return wrap;
}

function formatStatValue(row, withMax) {
  if (withMax && row.max) return `${row.value || ""}/${row.max}`;
  return row.value || "";
}

// チャットパレット記法(5.11): 「[判定コマンド] 【技能名】」を1行ずつ並べる。
function formatSkillLine(skill) {
  const command = (skill.command || "").trim();
  const label = (skill.label || "").trim();
  if (!command && !label) return "";
  return label ? `${command} 【${label}】` : command;
}

function buildChatPaletteText(npc) {
  return npc.skills.map(formatSkillLine).filter((line) => line !== "").join("\n");
}

// ココフォリアのクリップボードAPI(kind:"character")形式のJSON文字列を組み立てる。
// docs.ccfolia.com/developer-api/clipboard-api で公式に型定義が示されている通り、
// params[].value は文字列型、status[].value/max は数値型と、能力値とステータスで
// 型が異なる(2026-07-24、公式ドキュメントを直接確認して修正。以前はvalueを両方とも
// 数値化しており、これが能力値が駒に反映されない原因だった)。
// status側は数値型が必須のため、「装甲：なし」や「DB：2d6」のように数値化できない値は
// ステータス欄には出力できない(NPCカード上の表示・チャットパレットには引き続き残る)。
function buildCcfoliaJson(npc) {
  const status = npc.status
    .map((s) => {
      const hasValue = s.value !== undefined && s.value !== null && String(s.value).trim() !== "";
      if (!hasValue) return null;
      const value = Number(normalizeDigits(String(s.value)));
      if (!Number.isFinite(value)) return null; // 数値化できない値はCCFOLIAのstatusに出せないため除外

      // maxが未入力の場合は0にはせず(Number("")が0になってしまう罠を避ける)、valueと同じ値にして
      // 「満タン」として扱う。
      const hasMax = s.max !== undefined && s.max !== null && String(s.max).trim() !== "";
      const maxNum = hasMax ? Number(normalizeDigits(String(s.max))) : NaN;
      return { label: s.label || "", value, max: Number.isFinite(maxNum) ? maxNum : value };
    })
    .filter((s) => s !== null);

  const data = {
    kind: "character",
    data: {
      name: npc.name || "",
      memo: npc.profile || "",
      status,
      params: npc.params.map((p) => ({
        label: p.label || "",
        value: String(p.value || ""),
      })),
      commands: buildChatPaletteText(npc),
    },
  };
  return JSON.stringify(data);
}

/* ============================================================
 * トグル構造の組み立て(5.5・5.8)
 * 見出しは常に「独立した段落」であるという前提(applyHeadingMark参照)に
 * もとづき、段落を先頭から見て見出し段落が出るたびに新しいdetailsを開始する。
 * ========================================================== */

function buildToggleTree(rootEl) {
  const frag = document.createDocumentFragment();
  const stack = [{ level: 0, container: frag }];

  Array.from(rootEl.childNodes).forEach((child) => {
    let markEl = null;
    if (child.nodeType === 1) {
      markEl = child.classList && child.classList.contains("h-mark")
        ? child
        : child.querySelector && child.querySelector(":scope > .h-mark");
    }

    if (markEl) {
      const level = parseInt(markEl.dataset.level || "1", 10);
      while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();

      const details = document.createElement("details");
      details.className = "toggle-block";
      details.id = markEl.dataset.hid || "";

      const summary = document.createElement("summary");
      summary.innerHTML = markEl.innerHTML;
      details.appendChild(summary);

      const bodyDiv = document.createElement("div");
      bodyDiv.className = "toggle-body";
      details.appendChild(bodyDiv);

      stack[stack.length - 1].container.appendChild(details);
      stack.push({ level, container: bodyDiv });
    } else {
      stack[stack.length - 1].container.appendChild(child);
    }
  });

  return frag;
}

/* ============================================================
 * プレビュー描画(5.8・5.9)
 * ========================================================== */

function renderPreview() {
  el.previewContent.innerHTML = "";
  // 検索マークはプレビュー・書き出しには持ち込まない(2026-07-27)。
  clearSearchHighlights();
  const clone = el.editorBody.cloneNode(true);
  el.previewContent.appendChild(buildToggleTree(clone));
  renderTocList(el.tocListInline);
  // 画面幅900px以上では常時表示のtoc-panel-inlineを使う(ハンバーガーメニューは
  // このとき非表示になるため、5.2で決めたNPCカード閲覧もここに出す必要がある)。
  renderNpcCardView(el.npcCardsInline);
}

let renderTimer = null;
function scheduleAutoRender() {
  // 本文・NPC・見出しに変更があったときは必ずここを通るので、自動保存(5.17)も
  // まとめてここから予約する。プレビュー再描画と違い、編集モードでも走らせる。
  scheduleAutosave();
  if (state.mode !== "preview") return;
  clearTimeout(renderTimer);
  renderTimer = setTimeout(renderPreview, 150);
}

/* ============================================================
 * 書き出し用スタンドアロンHTMLの生成(5.14-1・5.15)
 * ========================================================== */

function buildStandaloneHtml() {
  const savedAt = new Date().toISOString();
  state.meta.savedAt = savedAt;
  clearSearchHighlights();

  const bodyClone = el.editorBody.cloneNode(true);
  // iOSが編集中に差し込む<span>は書き出しにも持ち込まない(5.18)。
  stripEditingArtifacts(bodyClone);
  // コピペボタンの対象テキストを data-copy-text に埋め込み、
  // 書き出し後の単体HTMLだけでもクリップボードコピーが動くようにする。
  // 複数段落にまたがる範囲は同じcpidの.cp-targetが段落の数だけ存在するため、
  // すべて連結する(1つ目だけを埋めると、書き出し後に途中までしかコピーできない)。
  bodyClone.querySelectorAll(".cp-btn").forEach((btn) => {
    const spans = bodyClone.querySelectorAll(`.cp-target[data-cpid="${btn.dataset.cpid}"]`);
    btn.setAttribute("data-copy-text", copyRangeText(spans));
    btn.removeAttribute("contenteditable"); // 編集画面用の指定は書き出しに持ち込まない
  });

  const toggleTree = buildToggleTree(bodyClone);
  const wrapper = document.createElement("div");
  wrapper.appendChild(toggleTree);
  const bodyHtml = wrapper.innerHTML;

  const tocHtml = getHeadingMarks()
    .map((m) => {
      const level = parseInt(m.dataset.level || "1", 10);
      // 以前はonclick属性にhidを生で埋めており、細工したhidでJSを注入できてしまっていた
      // (2026-07-27のセキュリティ点検で確認)。属性値としてエスケープして持たせ、
      // クリック処理は書き出し先のJS側でイベント委譲する方式に変更した。
      return `<a href="#${escapeHtml(m.dataset.hid)}" class="toc-link" data-hid="${escapeHtml(m.dataset.hid)}" style="padding-left:${(level - 1) * 14}px">${escapeHtml(headingLabelText(m))}</a>`;
    })
    .join("\n");

  const npcCardsHtml = buildNpcCardsHtml();

  const jsonData = {
    schemaVersion: SCHEMA_VERSION,
    savedAt,
    sourceFileName: state.meta.sourceFileName || null,
    // 再読み込み用の本文も、検索マークとiOSの編集痕跡を取り除いた状態で保存する。
    bodyHtml: currentBodyHtmlForSave(),
    npcs: state.npcs,
  };
  const jsonText = JSON.stringify(jsonData, null, 2).replace(/</g, "\\u003c");

  // 書き出したファイル自体にもCSPを付け、多層防御にする(2026-07-27のセキュリティ点検)。
  // nonceを付けた自前の<style>/<script>だけを許可するため、万一本文に
  // イベントハンドラ属性(on*)が紛れ込んでも、開いた先のブラウザ側で実行が止まる。
  // default-src 'none' により外部への通信・読み込みも一切行わない。
  const nonce = uid("n").replace(/[^A-Za-z0-9]/g, "").slice(0, 32);
  const csp = [
    "default-src 'none'",
    `style-src 'nonce-${nonce}'`,
    `script-src 'nonce-${nonce}'`,
    "img-src data:",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");

  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(state.meta.sourceFileName || "シナリオ")}</title>
<style nonce="${nonce}">
${STANDALONE_CSS}
</style>
</head>
<body>
<button type="button" id="btn-toc-open" class="toc-toggle-btn">☰ 目次・NPC</button>
<div class="layout">
  <div class="content">
${bodyHtml}
  </div>
  <aside class="toc" id="toc-panel">
    <div class="toc__header">
      <strong>目次・NPC</strong>
      <button type="button" id="btn-toc-close">×</button>
    </div>
    <div class="toc__section-title">目次</div>
    ${tocHtml}
    <div class="toc__section-title">NPCカード</div>
    ${npcCardsHtml}
  </aside>
</div>
<div class="toast" id="toast" hidden></div>
<script nonce="${nonce}">
${STANDALONE_JS}
</script>
<script type="application/json" id="${STATE_SCRIPT_ID}" nonce="${nonce}">
${jsonText}
</script>
</body>
</html>`;
}

// 書き出しHTML用: NPCカードをHTML文字列として組み立てる(5.10・5.11)。
// ライブ編集アプリのbuildNpcCardEl(DOM版)と表示内容は同じだが、単体HTMLファイルに
// 直接埋め込む必要があるため、目次のtocHtmlと同様に文字列組み立て版を別途用意している。
// コピーボタンはSTANDALONE_JS側の.cp-btn委譲リスナー(data-copy-text読み取り)をそのまま使う。
function buildNpcCardsHtml() {
  if (state.npcs.length === 0) {
    return '<p class="toc-empty-note">登録されたNPCがありません。</p>';
  }
  return state.npcs.map(buildNpcCardHtml).join("\n");
}

function buildNpcCardHtml(npc) {
  let html = `<div class="npc-card" data-npc-id="${escapeHtml(npc.id)}">`;
  html += `<div class="npc-card__name">${escapeHtml(npc.name || "(名前未設定)")}</div>`;
  if (npc.profile) {
    html += `<p class="npc-card__profile">${escapeHtml(npc.profile)}</p>`;
  }
  if (npc.params.length > 0) html += buildNpcStatTableHtml("能力値", npc.params, false);
  if (npc.status.length > 0) html += buildNpcStatTableHtml("ステータス", npc.status, true);

  if (npc.skills.length > 0) {
    html += `<div class="npc-card__section-title">技能・チャットパレット</div>`;
    html += `<div class="npc-card__skills">`;
    npc.skills.forEach((s) => {
      const line = formatSkillLine(s);
      if (line) html += `<div class="npc-card__skill-line">${escapeHtml(line)}</div>`;
    });
    html += `</div>`;
  }

  html += `<div class="npc-card__actions">`;
  html += `<button type="button" class="cp-btn" data-copy-text="${escapeHtml(buildChatPaletteText(npc))}">📋 チャットパレットをコピー</button>`;
  html += `<button type="button" class="cp-btn" data-copy-text="${escapeHtml(buildCcfoliaJson(npc))}">📋 ココフォリア駒出力</button>`;
  html += `</div>`;
  html += `</div>`;
  return html;
}

function buildNpcStatTableHtml(title, rows, withMax) {
  let html = `<div class="npc-card__section"><div class="npc-card__section-title">${escapeHtml(title)}</div><div class="npc-card__stat-grid">`;
  rows.forEach((r) => {
    html += `<div class="npc-card__stat-cell">${escapeHtml(r.label || "")}: ${escapeHtml(formatStatValue(r, withMax))}</div>`;
  });
  html += `</div></div>`;
  return html;
}

const STANDALONE_CSS = `
:root {
  --accent:#ff9500; --danger:#c62828; --bg:#f4f4f2; --panel-bg:#ffffff;
  --border:#ddd6c4; --cp-bg:#ffe9cc; --text:#222222; --text-muted:#555555; --text-faint:#888888;
}
@media (prefers-color-scheme: dark) {
  :root {
    --accent:#ff9f0a; --danger:#e57373; --bg:#1c1c1e; --panel-bg:#28282c;
    --border:#47453c; --cp-bg:#3d2b0a; --text:#e8e8e6; --text-muted:#b6b6b2; --text-faint:#8f8f8b;
  }
}
body { font-family: "Hiragino Sans", "Hiragino Kaku Gothic ProN", -apple-system, BlinkMacSystemFont, "Segoe UI", "Yu Gothic UI", "Yu Gothic", Meiryo, sans-serif; margin:0; padding:12px; background:var(--bg); color:var(--text); line-height:1.8; }
.layout { display:flex; gap:16px; align-items:flex-start; }
.content { flex:1; min-width:0; max-width:720px; margin:0 auto; background:var(--panel-bg); border-radius:8px; padding:14px; font-size:0.95rem; }
.content p { margin:0 0 0.9em; }
.h-mark { display:none; }
.toggle-block { border:1px solid var(--border); border-radius:6px; padding:6px 10px; margin:0 0 10px; }
.toggle-block > summary { font-weight:bold; cursor:pointer; padding:4px 0; }
.toggle-body { padding-left:4px; margin-top:6px; }
.cp-wrap { display:block; border-left:3px solid var(--accent); background:var(--cp-bg); padding:8px 10px; margin:8px 0; border-radius:0 6px 6px 0; }
.cp-target { display:block; margin-bottom:6px; }
.cp-btn { display:inline-block; padding:4px 10px; font-size:0.8rem; border:none; border-radius:5px; background:var(--accent); color:#fff; }
.toc-toggle-btn { position:fixed; top:10px; right:10px; z-index:20; border:none; background:var(--accent); color:#fff; padding:8px 12px; border-radius:6px; }
.toc { display:none; }
.toc.is-open { display:block; position:fixed; top:0; right:0; height:100%; width:min(280px,85vw); background:var(--panel-bg); color:var(--text); z-index:30; box-shadow:-2px 0 8px rgba(0,0,0,0.2); padding:12px; overflow-y:auto; }
.toc__header { display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; }
.toc a { display:block; padding:4px 0; font-size:0.85rem; color:var(--accent); text-decoration:none; }
.toc__section-title { font-size:0.78rem; color:var(--text-faint); margin:14px 0 6px; }
.toc-empty-note { font-size:0.85rem; color:var(--text-faint); }
@media (min-width:900px) {
  .toc-toggle-btn { display:none; }
  .toc { display:block; width:280px; flex-shrink:0; background:var(--panel-bg); border-radius:8px; padding:12px; position:sticky; top:12px; }
}
.npc-card { border:1px solid var(--border); border-radius:8px; padding:10px; margin-bottom:12px; background:var(--panel-bg); }
.npc-card__name { font-weight:bold; font-size:1rem; margin-bottom:4px; }
.npc-card__profile { font-size:0.85rem; color:var(--text-muted); white-space:pre-wrap; margin:0 0 8px; }
.npc-card__section { margin-bottom:8px; }
.npc-card__section-title { font-size:0.78rem; color:var(--text-faint); margin-bottom:4px; }
.npc-card__stat-grid { display:flex; flex-wrap:wrap; gap:4px 8px; }
.npc-card__stat-cell { font-size:0.8rem; background:var(--bg); border-radius:4px; padding:2px 6px; }
.npc-card__skills { display:flex; flex-direction:column; gap:2px; }
.npc-card__skill-line { font-size:0.78rem; font-family:monospace; }
.npc-card__actions { display:flex; flex-wrap:wrap; gap:6px; margin-top:8px; }
.npc-card--highlight { outline:3px solid var(--accent); outline-offset:2px; }
.int-link { color:var(--accent); text-decoration:underline; }
.toast { position:fixed; bottom:70px; left:50%; transform:translateX(-50%); background:#263238; color:#fff; padding:8px 18px; border-radius:20px; font-size:0.85rem; z-index:50; box-shadow:0 2px 8px rgba(0,0,0,0.3); max-width:90vw; text-align:center; }
.toast.is-error { background:var(--danger); }
`;

const STANDALONE_JS = `
function jumpToHeading(id) {
  var target = document.getElementById(id);
  if (!target) return;
  var d = target.tagName === 'DETAILS' ? target : target.closest('details');
  while (d) { d.open = true; d = d.parentElement ? d.parentElement.closest('details') : null; }
  // 狭い画面で開いた目次パネル(画面幅の85%を覆う)は、見出しへ飛んだら閉じる
  // (2026-12-04、Mikoto要望。ツール本体のプレビュータブで目次を押すと閉じるのに合わせた)。
  // PC幅では.is-openを付けずに常時表示しているため、外しても何も変わらない。
  document.getElementById('toc-panel').classList.remove('is-open');
  scrollToBelowFixed(target);
}
// 見出しを画面の一番上に合わせると、狭い画面では右上に固定した「☰ 目次・NPC」ボタンと
// 重なるため、ボタンが出ているときはその下端より下に来るようにスクロールする
// (2026-12-04、Mikoto要望。ツール本体のscrollToBelowChromeに合わせた対応)。
function scrollToBelowFixed(target) {
  var GAP_PX = 8;
  var offset = GAP_PX;
  var btn = document.getElementById('btn-toc-open');
  if (btn && getComputedStyle(btn).display !== 'none') {
    offset = btn.getBoundingClientRect().bottom + GAP_PX;
  }
  var top = target.getBoundingClientRect().top + window.scrollY - offset;
  window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
}
var toastTimer = null;
function showToast(message, isError) {
  var t = document.getElementById('toast');
  t.textContent = message;
  t.classList.toggle('is-error', !!isError);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { t.hidden = true; }, 2000);
}
document.addEventListener('click', function (e) {
  var btn = e.target.closest('.cp-btn');
  if (!btn) return;
  var text = btn.getAttribute('data-copy-text') || '';
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(
      function () { showToast('コピーしました'); },
      function () { fallbackCopy(text); }
    );
  } else {
    fallbackCopy(text);
  }
});
function fallbackCopy(text) {
  try {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    var ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (ok) {
      showToast('コピーしました');
    } else {
      showToast('コピーに失敗しました', true);
    }
  } catch (e) {
    showToast('コピーに失敗しました', true);
  }
}
document.getElementById('btn-toc-open').addEventListener('click', function () {
  document.getElementById('toc-panel').classList.add('is-open');
});
document.getElementById('btn-toc-close').addEventListener('click', function () {
  document.getElementById('toc-panel').classList.remove('is-open');
});
// 目次リンクはonclick属性をやめ、data-hidを読むイベント委譲に変更(2026-07-27)
document.addEventListener('click', function (e) {
  var a = e.target.closest('.toc-link');
  if (!a) return;
  e.preventDefault();
  jumpToHeading(a.getAttribute('data-hid'));
});
document.addEventListener('click', function (e) {
  var link = e.target.closest('.int-link');
  if (!link) return;
  e.preventDefault();
  var type = link.getAttribute('data-link-type');
  var target = link.getAttribute('data-target');
  if (type === 'heading') {
    jumpToHeading(target);
  } else if (type === 'npc') {
    var panel = document.getElementById('toc-panel');
    if (getComputedStyle(panel).display === 'none') {
      panel.classList.add('is-open');
    }
    var card = panel.querySelector('[data-npc-id="' + target + '"]');
    if (card) {
      card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      card.classList.add('npc-card--highlight');
      setTimeout(function () { card.classList.remove('npc-card--highlight'); }, 1500);
    }
  }
});
`;

/* ============================================================
 * Markdown・TXT書き出し(5.14-2・5.14-3)
 * HTML書き出しとは別に、見出し・本文を「見出し段落は独立している」という
 * 前提(applyHeadingMark参照)にもとづき木構造化して書き出す。
 * NPCカード・コピー&ペーストボタンは記録用途に不要のため出力に含めない。
 * ========================================================== */

function getHeadingTextByHid(hid) {
  const mark = getHeadingMarks().find((m) => m.dataset.hid === hid);
  return headingLabelText(mark);
}

// 見出しへの内部リンク(5.13)をMarkdownのアンカーリンク`[text](#slug)`に変換するための
// スラッグ生成。Notion実際のアンカー生成規則そのものではなく、GitHub等で一般的な
// slug化ルール(小文字化・空白をハイフンに・記号除去、日本語はそのまま残す)にもとづく
// 暫定実装(推測です)。11章7番の検証は英単語見出し1件のみのため、日本語見出しでの
// 実際の動作(Notion側のアンカーと一致するか)は未検証。
function slugifyHeading(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\-_ ]+/gu, "")
    .replace(/\s+/g, "-");
}

// 見出し段落をもとに、本文全体を{level, heading, bodyNodes, children}の木構造にする。
// buildToggleTree(HTML書き出し用)と同じ「見出しは独立した段落」という前提を使うが、
// 見出しレベルごとに出力形式が異なるMarkdown/TXTでは木構造のまま持っておく必要があるため
// 別関数として用意している。
function buildSectionTree(rootEl) {
  const root = { level: 0, heading: null, bodyNodes: [], children: [] };
  const stack = [root];

  Array.from(rootEl.childNodes).forEach((child) => {
    let markEl = null;
    if (child.nodeType === 1) {
      markEl = child.classList && child.classList.contains("h-mark")
        ? child
        : child.querySelector && child.querySelector(":scope > .h-mark");
    }

    if (markEl) {
      const level = parseInt(markEl.dataset.level || "1", 10);
      while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
      const node = { level, heading: markEl, bodyNodes: [], children: [] };
      stack[stack.length - 1].children.push(node);
      stack.push(node);
    } else {
      stack[stack.length - 1].bodyNodes.push(child);
    }
  });

  return root;
}

// 段落内のHTML(装飾・コピペボタン)をMarkdown用のインライン記法に変換する。
// 太字→**text**、イタリック→*text*、下線→<u>text</u>(5.6参照)。
// コピペボタンは記録用途に不要のため、対象テキストだけ残してボタンは除去する。
function convertInlineToMarkdown(node) {
  let out = "";
  node.childNodes.forEach((child) => {
    if (child.nodeType === Node.TEXT_NODE) {
      out += child.textContent;
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      if (child.classList && child.classList.contains("cp-btn")) {
        return;
      }
      const tag = child.tagName;
      if (tag === "BR") {
        // Markdownの強制改行(行末に半角スペース2つ)。段落の区切りは
        // bodyParagraphsAsMarkdownが空行で表す(5.20)。
        // ※Notion上での見え方は未検証。
        out += "  \n";
      } else if (tag === "STRONG" || tag === "B") {
        out += "**" + convertInlineToMarkdown(child) + "**";
      } else if (tag === "EM" || tag === "I") {
        out += "*" + convertInlineToMarkdown(child) + "*";
      } else if (tag === "U") {
        out += "<u>" + convertInlineToMarkdown(child) + "</u>";
      } else if (child.classList && child.classList.contains("int-link")) {
        const label = convertInlineToMarkdown(child);
        if (child.dataset.linkType === "heading") {
          const headingText = getHeadingTextByHid(child.dataset.target);
          out += `[${label}](#${slugifyHeading(headingText)})`;
        } else {
          // NPCカードは記録用途に不要のためMarkdown出力に含めない(5.10)。リンク先が
          // 存在しないため、リンクにはせずラベルのテキストだけ残す。
          out += label;
        }
      } else {
        out += convertInlineToMarkdown(child);
      }
    }
  });
  return out;
}

function bodyParagraphsAsMarkdown(bodyNodes) {
  return bodyNodes
    .filter((n) => n.nodeType === 1 && n.tagName === "P")
    .map((p) => convertInlineToMarkdown(p).trim())
    .filter((t) => t !== "")
    .join("\n\n");
}

function renderMarkdownNode(node) {
  let out = "";
  const bodyText = bodyParagraphsAsMarkdown(node.bodyNodes);

  if (node.heading) {
    // 見出しの中に詰まった改行があっても、<summary>は1行に収める(5.20)。
    const headingText = convertInlineToMarkdown(node.heading).replace(/\s*\n\s*/g, " ").trim();
    // 全階層をトグルリスト形式(<details><summary>、11章7番参照)で出力する。
    // 以前は最上位の見出しだけ通常の見出し4(トグルなし)にしていたが(貼り付け経由では
    // トグル見出しのショートカットが機能しなかったため)、折りたたみを優先したいとの
    // 要望を受け、最上位も含めて統一した(2026-07-24、Mikoto要望)。
    out += "<details>\n<summary>" + headingText + "</summary>\n\n";
    if (bodyText) out += bodyText + "\n\n";
    node.children.forEach((child) => { out += renderMarkdownNode(child); });
    out += "</details>\n\n";
  } else {
    if (bodyText) out += bodyText + "\n\n";
    node.children.forEach((child) => { out += renderMarkdownNode(child); });
  }
  return out;
}

function buildMarkdownExport() {
  clearSearchHighlights();
  const clone = el.editorBody.cloneNode(true);
  const tree = buildSectionTree(clone);
  return renderMarkdownNode(tree).trim() + "\n";
}

// TXT書き出し(Claude判断で暫定決定、5.14-3参照): 記号・Markdown記法を使わず、
// 見出しは階層レベルに応じたインデントを付けて改行区切りで並べ、本文を続ける。
// コピペボタン(<button class="cp-btn">)のラベル文字は本文ではないため、
// textContentを取る前に取り除く。
// 詰まった改行(<br>)はtextContentでは消えてしまうため、改行として取り出す(5.20)。
function plainTextExcludingCopyButtons(p) {
  const clone = p.cloneNode(true);
  clone.querySelectorAll(".cp-btn").forEach((btn) => btn.remove());
  clone.querySelectorAll("br").forEach((br) => br.replaceWith(document.createTextNode("\n")));
  return (clone.textContent || "").trim();
}

function renderTxtNode(node) {
  let out = "";
  if (node.heading) {
    const indent = "  ".repeat(Math.max(node.level - 1, 0));
    out += indent + headingLabelText(node.heading) + "\n";
  }
  const bodyText = node.bodyNodes
    .filter((n) => n.nodeType === 1 && n.tagName === "P")
    .map((p) => plainTextExcludingCopyButtons(p))
    .filter((t) => t !== "")
    // 段落の区切りは空行、詰まった改行は改行1つ(5.20)
    .join("\n\n");
  if (bodyText) out += bodyText + "\n";
  node.children.forEach((child) => { out += renderTxtNode(child); });
  if (node.heading) out += "\n";
  return out;
}

function buildTxtExport() {
  clearSearchHighlights();
  const clone = el.editorBody.cloneNode(true);
  const tree = buildSectionTree(clone);
  return renderTxtNode(tree).trim() + "\n";
}

function downloadFile(content, mimeType, fileName) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/* ------------------------------------------------------------
 * HTMLの上書き保存(5.14)
 *
 * 一時保存のたびに新しいファイルが増えてフォルダが煩雑になる、という要望
 * (2026-08-01、Mikoto)への対応。File System Access APIで保存先ファイルへの
 * 参照(ハンドル)を保持し、2回目以降はダイアログなしで同じファイルを上書きする。
 * このAPIはChrome/Edge系のみ対応で、Safari(iOS/macOS)とFirefoxは非対応のため、
 * 非対応環境では従来通りの<a download>方式にそのままフォールバックする。
 * ---------------------------------------------------------- */

const canOverwriteSave =
  typeof window.showSaveFilePicker === "function" && window.isSecureContext;

// ハンドルはJSONに直列化できずlocalStorageに入らないため、IndexedDBに保存する。
// 同じDBを自動保存(5.17)とも共用している。
const DB_NAME = "scenario-tool";
const DB_VERSION = 2;
const STORE_HANDLES = "handles";
const STORE_AUTOSAVES = "autosaves";
const HANDLE_KEY = "html-export";

function withStore(storeName, mode, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, DB_VERSION);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains(STORE_HANDLES)) db.createObjectStore(STORE_HANDLES);
      if (!db.objectStoreNames.contains(STORE_AUTOSAVES)) db.createObjectStore(STORE_AUTOSAVES);
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(storeName, mode);
      const req = run(tx.objectStore(storeName));
      tx.oncomplete = () => {
        db.close();
        resolve(req ? req.result : undefined);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

// プライベートブラウズなどIndexedDBが使えない環境でも、上書き保存以外の動作は
// 妨げないよう、失敗しても黙って諦める。
async function loadStoredHandle() {
  try {
    return (await withStore(STORE_HANDLES, "readonly", (s) => s.get(HANDLE_KEY))) || null;
  } catch (err) {
    return null;
  }
}

async function storeHandle(handle) {
  try {
    await withStore(STORE_HANDLES, "readwrite", (s) => s.put(handle, HANDLE_KEY));
  } catch (err) {
    /* 保存できなくても、そのセッション中の上書き保存は動く */
  }
}

let htmlFileHandle = null; // 現在の上書き保存先。ファイルを読み込み直すとリセットする
let isSaving = false;

function exportBaseName() {
  return (state.meta.sourceFileName || "シナリオ").replace(/\.[^.]+$/, "");
}

// iPhone・iPad向けの代替手段(2026-08-01)。iOSにはページからローカルファイルを直接
// 上書きする仕組みがないため、共有シートの「ファイルに保存」を経由させる。同じ場所に
// 同じ名前で保存しようとするとiOS側が「置き換え」を提案するので、実質的な上書きになる。
function detectShareFileSupport() {
  try {
    if (!navigator.share || !navigator.canShare) return false;
    const probe = new File(["<!doctype html>"], "probe.html", { type: "text/html" });
    return navigator.canShare({ files: [probe] });
  } catch (err) {
    return false;
  }
}

const canShareHtmlFile = detectShareFileSupport();

function updateExportUi() {
  const isHtml = el.exportFormatSelect.value === "html";
  const hasTarget = canOverwriteSave && isHtml && !!htmlFileHandle;
  el.btnExportDownload.textContent = hasTarget ? "上書き保存" : "書き出す";
  el.exportTarget.textContent = hasTarget ? `保存先: ${htmlFileHandle.name}` : "";
  el.exportTarget.hidden = !hasTarget;
  el.btnExportSaveAs.hidden = !hasTarget;
  el.btnExportShare.hidden = !(canShareHtmlFile && isHtml);
}

async function shareHtmlFile(content) {
  const file = new File([content], exportBaseName() + "_整形.html", { type: "text/html" });
  try {
    // filesと一緒にtitle/textを渡すと、iOSがそれを別の共有項目として扱い、
    // 「ファイルに保存」でテキストファイルとHTMLファイルの2つが作られてしまう
    // (2026-08-01、Mikoto実機報告)。共有するのはファイル1つだけにする。
    await navigator.share({ files: [file] });
  } catch (err) {
    // 共有シートを閉じた(AbortError)場合は通知しない
    if (err && err.name === "AbortError") return;
    showToast("共有できませんでした。", true);
  }
}

// 前回の保存先と同じファイルを開き直したときだけ、上書き先として引き継ぐ。
// 別のシナリオを読み込んでいるときに前のシナリオを上書きしてしまうのを防ぐため、
// ファイル名が一致する場合に限定している。
async function adoptStoredHandleForNames(fileNames) {
  if (!canOverwriteSave) return;
  const stored = await loadStoredHandle();
  if (!stored || !fileNames.includes(stored.name)) return;
  htmlFileHandle = stored;
  updateExportUi();
}

// リロード後の初回保存では、ブラウザが書き込み許可をユーザーに再確認する。
// これはブラウザ側の仕様で省略できない。
async function writeToHandle(handle, content) {
  const opts = { mode: "readwrite" };
  if (typeof handle.queryPermission === "function") {
    let perm = await handle.queryPermission(opts);
    if (perm !== "granted" && typeof handle.requestPermission === "function") {
      perm = await handle.requestPermission(opts);
    }
    if (perm !== "granted") return false;
  }
  const writable = await handle.createWritable();
  await writable.write(content);
  await writable.close();
  return true;
}

async function saveHtmlAs(content) {
  let handle;
  try {
    handle = await window.showSaveFilePicker({
      suggestedName: exportBaseName() + "_整形.html",
      types: [{ description: "HTMLファイル", accept: { "text/html": [".html"] } }],
    });
  } catch (err) {
    return; // ダイアログをキャンセルした(AbortError)場合は何もしない
  }
  if (await writeToHandle(handle, content)) {
    htmlFileHandle = handle;
    await storeHandle(handle);
    updateExportUi();
    showToast("保存しました。");
  } else {
    showToast("保存が許可されませんでした。", true);
  }
}

async function runExport(forceSaveAs) {
  if (isSaving) return;
  const base = exportBaseName();
  const format = el.exportFormatSelect.value;

  if (format === "markdown") {
    downloadFile(buildMarkdownExport(), "text/markdown", base + "_記録用.md");
    return;
  }
  if (format === "text") {
    downloadFile(buildTxtExport(), "text/plain", base + "_記録用.txt");
    return;
  }

  const content = buildStandaloneHtml();
  if (!canOverwriteSave) {
    downloadFile(content, "text/html", base + "_整形.html");
    return;
  }

  isSaving = true;
  el.btnExportDownload.disabled = true;
  el.btnExportSaveAs.disabled = true;
  try {
    if (!forceSaveAs && htmlFileHandle) {
      const ok = await writeToHandle(htmlFileHandle, content);
      showToast(ok ? "上書き保存しました。" : "保存が許可されませんでした。", !ok);
    } else {
      await saveHtmlAs(content);
    }
  } catch (err) {
    // 保存先ファイルが移動・削除されている場合などにここへ来る。
    // 参照が無効になっているので手放し、別名保存からやり直してもらう。
    htmlFileHandle = null;
    updateExportUi();
    showToast("保存できませんでした。もう一度お試しください。", true);
  } finally {
    isSaving = false;
    el.btnExportDownload.disabled = false;
    el.btnExportSaveAs.disabled = false;
  }
}

el.btnExportDownload.addEventListener("click", () => runExport(false));
el.btnExportSaveAs.addEventListener("click", () => runExport(true));
el.btnExportShare.addEventListener("click", () => shareHtmlFile(buildStandaloneHtml()));
el.exportFormatSelect.addEventListener("change", updateExportUi);
updateExportUi();

/* ============================================================
 * 自動保存と復元(5.17)
 *
 * iPhone・iPadではローカルファイルの上書き保存ができない(5.14)ため、
 * 「作業途中は保存操作そのものを不要にする」方向で解決する(2026-08-01、Mikoto要望)。
 * 編集内容をブラウザ内(IndexedDB)に自動保存し、次に開いたときに続きから再開できる
 * ようにすることで、一時保存のためにファイルを書き出す必要をなくす。
 * ========================================================== */

const AUTOSAVE_MAX = 5; // 直近5シナリオ分だけ残す
const AUTOSAVE_DELAY_MS = 3000;

// 検索マーク(.search-hit)は表示用の一時的なもので、書き出しにも含めていない(5.16)。
// 実行中の検索を邪魔しないよう、複製した側から取り除いてから保存する。
function currentBodyHtmlForSave() {
  // 検索マークもiOSの編集痕跡も無いときが大半なので、その場合は複製せずそのまま返す
  // (長いシナリオでは本文全体の複製が数秒おきの負荷になるため。2026-08-01)。
  const needsClean = el.editorBody.querySelector(".search-hit") || hasEditingArtifacts(el.editorBody);
  if (!needsClean) return el.editorBody.innerHTML;
  const clone = el.editorBody.cloneNode(true);
  clone.querySelectorAll(".search-hit").forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    mark.remove();
    parent.normalize();
  });
  // needsCleanの判定どおり、編集の痕跡も保存データに持ち込まない
  stripEditingArtifacts(clone);
  return clone.innerHTML;
}

let autosaveTimer = null;
function scheduleAutosave() {
  if (!state.loaded) return;
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(runAutosave, AUTOSAVE_DELAY_MS);
}

// 保存できたかを返す(ファイルの入れ替え前に、確実に保存できたかを確かめるため)
async function runAutosave() {
  if (!state.loaded) return false;
  const key = state.meta.sourceFileName || "シナリオ";
  const entry = {
    key,
    sourceFileName: key,
    savedAt: new Date().toISOString(),
    bodyHtml: currentBodyHtmlForSave(),
    // NPCに複製できない値が紛れ込んでいても保存が失敗しないよう、JSONを経由して単純化する。
    npcs: JSON.parse(JSON.stringify(state.npcs || [])),
  };
  try {
    await withStore(STORE_AUTOSAVES, "readwrite", (s) => s.put(entry, key));
    await pruneAutosaves();
    return true;
  } catch (err) {
    /* 保存できなくても編集は続けられるので、通知はしない */
    return false;
  }
}

async function listAutosaves() {
  try {
    const all = await withStore(STORE_AUTOSAVES, "readonly", (s) => s.getAll());
    return (all || []).sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
  } catch (err) {
    return [];
  }
}

async function pruneAutosaves() {
  const list = await listAutosaves();
  for (const entry of list.slice(AUTOSAVE_MAX)) {
    await withStore(STORE_AUTOSAVES, "readwrite", (s) => s.delete(entry.key));
  }
}

function relativeTimeLabel(iso) {
  const t = Date.parse(iso);
  if (!t) return "";
  const min = Math.floor((Date.now() - t) / 60000);
  if (min < 1) return "たった今";
  if (min < 60) return `${min}分前`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours}時間前`;
  return `${Math.floor(hours / 24)}日前`;
}

// 「別のファイルに入れ替える」で読み込み画面に戻ったときは、いま開いているシナリオを
// 一覧から外す(2026-10-16)。最初の読み込み画面ではnullのまま。
let resumeExcludeKey = null;

async function renderResumePanel() {
  const list = (await listAutosaves()).filter((entry) => entry.key !== resumeExcludeKey);
  el.resumeList.textContent = "";
  if (list.length === 0) {
    el.resumePanel.hidden = true;
    return;
  }
  list.forEach((entry) => {
    const row = document.createElement("div");
    row.className = "resume__row";

    // ファイル名は読み込んだファイル由来の文字列なので、必ずtextContentで入れる(8.1)。
    const name = document.createElement("span");
    name.className = "resume__name";
    name.textContent = `${entry.sourceFileName}(${relativeTimeLabel(entry.savedAt)})`;

    const restore = document.createElement("button");
    restore.type = "button";
    restore.className = "btn btn--secondary btn--small";
    restore.textContent = "復元";
    restore.addEventListener("click", () => restoreAutosave(entry));

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn btn--danger btn--small";
    remove.textContent = "削除";
    remove.addEventListener("click", async () => {
      try {
        await withStore(STORE_AUTOSAVES, "readwrite", (s) => s.delete(entry.key));
      } catch (err) {
        /* 消せなくても一覧の再描画で状態は合う */
      }
      renderResumePanel();
    });

    row.append(name, restore, remove);
    el.resumeList.appendChild(row);
  });
  el.resumePanel.hidden = false;
}

function restoreAutosave(entry) {
  // 保存時点で洗浄済みの本文だが、保存領域が後から書き換えられている可能性を考え、
  // ファイル読み込みと同じサニタイズを必ず通す(8.1)。
  el.editorBody.innerHTML = sanitizeLoadedBodyHtml(entry.bodyHtml || "");
  // 復元した本文も、読み込み時と同じく段落構造を整えてから使う(5.18)。
  normalizeEditorStructure();
  state.meta = {
    schemaVersion: SCHEMA_VERSION,
    savedAt: entry.savedAt || null,
    sourceFileName: entry.sourceFileName || "シナリオ",
  };
  state.npcs = sanitizeLoadedNpcs(entry.npcs || []);
  finishLoad(state.meta.sourceFileName, "自動保存から復元");
  // 複数ファイルを連結した場合、sourceFileNameは " / " 区切りで連結されている(5.1)。
  adoptStoredHandleForNames(String(state.meta.sourceFileName).split(" / "));
}

// 本文への直接入力(キー入力・IME確定など)を拾う。ボタン操作による変更は
// scheduleAutoRender 側からまとめて拾っている。
el.editorBody.addEventListener("input", scheduleAutosave);

renderResumePanel();
