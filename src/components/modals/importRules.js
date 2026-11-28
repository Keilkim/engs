// Pure import rules shared by AddSourceModal, sourceHelpers and the viewer's
// recovery actions (no DOM / network, so node tests cover them).

// Above this many pages the inline `pages` row can exceed the insert limit.
const LARGE_PDF_PAGES = 30;

export function largePdfWarning(pageCount) {
  return pageCount > LARGE_PDF_PAGES
    ? `이 PDF는 ${pageCount}페이지로 용량이 커서 저장에 실패할 수 있어요. 실패하면 더 적은 페이지로 나눠서 올려보세요.`
    : '';
}

/** User-facing message for a failed /api/pdf-proxy response (415 is handled by the caller). */
export function pdfProxyMessage(status, body = {}) {
  if (status === 413) {
    const mb = Number(body.size) > 0 ? ` (약 ${Math.ceil(Number(body.size) / (1024 * 1024))}MB)` : '';
    return `PDF 용량이 커서${mb} 링크로는 가져올 수 없어요. 파일을 내려받아 '파일 올리기'로 추가해 주세요.`;
  }
  if (status === 429) return body.error || '오늘 사용 한도를 다 썼어요. 내일 다시 시도해 주세요.';
  if (status === 401) return '로그인이 만료되었어요. 다시 로그인한 후 시도해 주세요.';
  return 'PDF를 가져오지 못했어요. 링크를 확인하고 잠시 후 다시 시도해 주세요.';
}

/**
 * Add the PDF's own text layer to each OCR page (chat material that does not
 * depend on OCR quality) and remember the full page count when only an overview
 * was ingested, so the viewer can say so.
 */
export function withPdfText(ocrData, { texts = [], totalPages } = {}) {
  const pages = ocrData.pages.map((page, i) => (texts[i] ? { ...page, text: texts[i] } : page));
  const next = { ...ocrData, pages };
  if (totalPages > pages.length) next.sourcePageCount = totalPages;
  return next;
}

/** 0-based indices of pages whose OCR threw (not pages that simply have no text). */
export function failedOcrPageIndices(ocrData) {
  return (ocrData?.pages || []).flatMap((page, i) => (page?.failed ? [i] : []));
}

/** Replace the retried pages, keeping each page's index and PDF text. */
export function mergeOcrRetry(ocrData, indices, retried) {
  const byIndex = new Map(indices.map((pageIndex, i) => [pageIndex, retried.pages[i]]));
  return {
    ...ocrData,
    pages: ocrData.pages.map((page, i) => {
      const fresh = byIndex.get(i);
      if (!fresh) return page;
      const { failed: _failed, ...kept } = page;
      return { ...kept, ...fresh, pageIndex: page.pageIndex ?? i };
    }),
  };
}

/** OCR that threw on every page is a failed import, not a source with no text. */
export function assertOcrRan(ocrData) {
  const pages = ocrData?.pages || [];
  if (pages.length && pages.every(page => page.failed)) {
    throw new Error('글자 인식을 시작하지 못했어요. 연결을 확인하고 다시 시도해 주세요.');
  }
  return ocrData;
}
