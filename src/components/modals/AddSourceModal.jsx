import { useState, useRef, useEffect, useMemo } from 'react';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { createSource, createYouTubeSource, getSavedYouTubeCaptions, uploadFile, deleteSource, removeUploadedFile } from '../../services/source';
import { convertPdfToImages } from '../../utils/pdfUtils';
import { makeThumbnailBlob, ocrAllPages, prepareWebCapture, storeThumbnail } from './sourceHelpers';
import { getYouTubeMetadata, fetchYouTubeCaptions, transcribeYouTubeCaptions, isWhisperAvailable, mapWhisperError } from '../../services/ai/youtube';
import { getInstagramPlayback, transcribeInstagram } from '../../services/ai/instagram';
import { TranslatableText } from '../translatable';
import { SkeletonImage } from '../Skeleton';
import { userFacingMessage } from '../../i18n/userMessage';
import { apiFetch } from '../../services/apiFetch';
import { readBlobAsDataURL } from '../../utils/abort';
import TranscriptionProgress from './TranscriptionProgress';
import { createImportTask } from './importTask';
import { indexSource } from '../../services/search';
import { captureSessionScope, assertSessionScope } from '../../services/sessionScope';
import { classifyMediaUrl, extractUrl, isInstagramLoginUrl } from '../../lib/mediaUrl';
import { studyCaptionRows } from '../../utils/captionRows';
import { largePdfWarning, pdfProxyMessage, withPdfText } from './importRules';
import { parseSrt } from '../../utils/srt';

// Discovery-added PDFs ingest only an OVERVIEW (keeps the inline `pages` insert small;
// interest-matching needs only the top pages). Manual uploads and pasted links ingest
// every page; an overview records the full page count so the viewer can say so.
const OVERVIEW_PAGES = 3;

// A remote URL is a PDF if its path ends in .pdf (query string tolerated).
function isPdfUrl(u) {
  try {
    return /\.pdf$/i.test(new URL(u).pathname);
  } catch {
    return false;
  }
}

// Import progress is reported as a step key (plus pages done/total for page loops),
// never as display text, so the progress block is the one place that words a step
// and nothing English can leak onto the screen.
const STEP_LABELS = {
  preview: '미리보기 만드는 중',
  convert: 'PDF 페이지 변환 중',
  ocr: '글자 인식 중',
  thumbnail: '썸네일 만드는 중',
  capture: '웹페이지 담는 중',
  fetchPdf: 'PDF 불러오는 중',
  upload: '파일 올리는 중',
  save: '저장 중',
  saveYoutube: '유튜브 영상 저장 중',
  transcribe: '음성 인식으로 자막 만드는 중',
  cancel: '취소하는 중',
};

function formatStep(progress) {
  if (!progress) return { label: '준비 중…', percent: null };
  const base = STEP_LABELS[progress.step] || '처리 중';
  const { done, total } = progress;
  if (!(total > 0) || !Number.isFinite(done)) return { label: `${base}…`, percent: null };
  const current = Math.min(total, done + 1);
  return { label: `${base} (${current}/${total})`, percent: Math.min(100, Math.round((done / total) * 100)) };
}

// Progress callbacks for helpers that still speak in strings (they are shared with
// other screens). The step comes from which helper is running, never from the text.
// A page loop with a known length counts its own calls (each call starts a page).
function pageProgress(report, step, total) {
  let started = 0;
  return () => report({ step, done: started++, total });
}

// convertPdfToImages learns the page count only after opening the file, and states it
// as "i/n" in its message; only those two numbers are read.
function pdfPageProgress(report) {
  return status => {
    const [, page, total] = /(\d+)\s*\/\s*(\d+)/.exec(String(status)) || [];
    report(total ? { step: 'convert', done: Number(page) - 1, total: Number(total) } : { step: 'convert' });
  };
}

export default function AddSourceModal({ isOpen, onClose, onSuccess, initialUrl = null, initialKind = null, initialTitle = null, fromShelf = false }) {
  const [activeTab, setActiveTab] = useState('file'); // 'file' | 'link'
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState(null); // { step, done?, total? }
  const [loadingKind, setLoadingKind] = useState(null); // 'save' | 'transcribe': which button is busy
  const [error, setError] = useState('');
  const fileInputRef = useRef(null);
  const taskRef = useRef(null);
  const [cancelling, setCancelling] = useState(false);

  // Link state (a single link input; YouTube is auto-detected from the URL)
  const [youtubePreview, setYoutubePreview] = useState(null); // { videoId, title, author, thumbnail }
  const [videoCaptions, setVideoCaptions] = useState(null);
  const captionCount = useMemo(() => studyCaptionRows(videoCaptions).length, [videoCaptions]);
  const [captionStatus, setCaptionStatus] = useState(''); // '' | 'loading' | 'found' | 'not_found' | 'error'
  const [instagramPreview, setInstagramPreview] = useState(null);
  const [instagramPreviewError, setInstagramPreviewError] = useState('');
  const previewAbort = useRef(null);
  const titleEdited = useRef(false);
  const [videoDuration, setVideoDuration] = useState(0); // seconds (for Whisper length guard)
  const [warning, setWarning] = useState('');
  const linkSeqRef = useRef(0); // guards against out-of-order link responses
  // A discovery card passes an explicit kind + real title; these refs let those hints
  // win over URL sniffing. Cleared when the user edits the URL manually.
  const kindOverrideRef = useRef(null);
  const forcedTitleRef = useRef(null);

  // Covers parent-driven closing, navigation, and unmount as well as our buttons.
  useEffect(() => {
    const sequence = linkSeqRef;
    return () => {
      taskRef.current?.cancel();
      taskRef.current = null;
      sequence.current++;
      previewAbort.current?.abort();
      setLoading(false);
      setCancelling(false);
      setLoadingStatus(null);
      setLoadingKind(null);
    };
  }, [isOpen]);

  // Prefill from a shelf (decode or discovery): switch to the link tab and run the
  // same preview flow as a manual paste. Must stay above the early return so hook
  // order is stable; fires once per open.
  useEffect(() => {
    if (isOpen && initialUrl) {
      setActiveTab('link');
      kindOverrideRef.current = initialKind;
      forcedTitleRef.current = initialTitle || null;
      if (initialTitle) setTitle(initialTitle);
      handleLinkChange(initialUrl);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialUrl]);

  // Escape behaves like an overlay tap, so an in-flight import keeps running.
  const dialogRef = useDialogFocus(isOpen, { onEscape: () => handleOverlayClick() });

  if (!isOpen) return null;

  // Link kind: what the URL itself says always wins for video (a discovery card's
  // 'web' label must never turn a video into a screenshot); the shelf hint only
  // chooses between pdf and web. Routes both the live preview and the submit action.
  // Pasted share text ("제목 https://…") is reduced to its link once; every route below
  // classifies, fetches and saves that link, never the surrounding text.
  const link = extractUrl(url);
  const media = classifyMediaUrl(link);
  const linkKind = media
    ? (media.provider === 'youtube' ? 'youtube' : 'embed')
    : (kindOverrideRef.current === 'pdf' || isPdfUrl(link)) ? 'pdf' : 'web';
  const isYoutube = linkKind === 'youtube';
  const isInstagram = media?.provider === 'instagram';
  const loginPage = !media && isInstagramLoginUrl(link);
  const retryPreview = isInstagram && !!instagramPreviewError && !videoCaptions;
  const checkingInstagram = isInstagram && !instagramPreview && !instagramPreviewError && !videoCaptions;
  const preview = isYoutube ? youtubePreview : instagramPreview;
  const needsCaptions = !videoCaptions && (isInstagram || (youtubePreview && ['not_found', 'error'].includes(captionStatus)));

  async function runImport(work, closeOnSuccess = true, kind = 'save') {
    if (taskRef.current) return;
    const task = createImportTask({
      removeSource: id => {
        assertSessionScope(task.sessionScope);
        return deleteSource(id, task.sessionScope);
      },
      removeUpload: path => {
        assertSessionScope(task.sessionScope);
        return removeUploadedFile(path, undefined, task.sessionScope);
      },
    });
    taskRef.current = task;
    setLoading(true);
    setLoadingKind(kind);
    setLoadingStatus(null);
    setCancelling(false);
    setError('');
    setWarning('');
    const report = progress => {
      if (taskRef.current === task && !task.signal.aborted) setLoadingStatus(progress);
    };
    let succeeded = false;
    let failure = null;
    let sessionSignal;
    try {
      task.sessionScope = await captureSessionScope();
      task.signal.throwIfAborted();
      assertSessionScope(task.sessionScope);
      sessionSignal = task.sessionScope.signal;
      sessionSignal.addEventListener('abort', task.cancel, { once: true });
      await work(task, report);
      assertSessionScope(task.sessionScope);
      task.signal.throwIfAborted();
      succeeded = true;
    } catch (err) {
      // A real failure after cancellation (e.g. storage cleanup) still needs to
      // be shown. AbortError alone is the expected, silent cancellation outcome.
      if (err?.name !== 'AbortError') failure = err;
      try {
        await task.rollback();
      } catch (cleanupError) {
        failure = new Error('저장하다 만 자료를 정리하지 못했어요. 연결을 확인한 뒤 서재를 다시 열어 주세요.', { cause: cleanupError });
      }
    } finally {
      sessionSignal?.removeEventListener('abort', task.cancel);
      if (taskRef.current === task) {
        taskRef.current = null;
        setLoading(false);
        setCancelling(false);
        setLoadingStatus(null);
        setLoadingKind(null);
        // Our own lines are shown as written; a raw database/Storage/network error never is.
        if (failure) setError(userFacingMessage(failure, { fallback: '자료를 추가하지 못했어요. 잠시 후 다시 시도해 주세요.' }));
        else if (succeeded && closeOnSuccess) {
          if (task.saved?.id != null) indexNewSource(task.saved.id, !task.isVideo && !titleEdited.current);
          onSuccess(task.saved);
          handleClose();
        } else if (task.closeWhenDone) handleClose();
      }
    }
  }

  // Make the new source findable by its words and meaning, in the background: the
  // modal has closed by then and a failure only means the Home backfill picks it up
  // later. Unless the learner named it, the server may give it a clearer title
  // (never a video's), and keeps the original so the card can offer it back.
  function indexNewSource(id, autoTitle) {
    indexSource(id, { autoTitle }).catch(err => {
      if (err?.name !== 'AbortError') console.warn('[search index] new source not indexed yet', err);
    });
  }

  function cancelImport(closeWhenDone = false) {
    const task = taskRef.current;
    if (!task) {
      if (closeWhenDone) handleClose();
      return;
    }
    task.closeWhenDone ||= closeWhenDone;
    task.cancel();
    setCancelling(true);
    setLoadingStatus({ step: 'cancel' });
  }

  // The card preview is uploaded right before its row is written. A saved row's
  // file goes with the row on rollback (deleteSource); one whose row never got
  // saved is removed here.
  async function saveWithThumbnail(task, preview, persist) {
    const { thumbnail, path } = await storeThumbnail(preview, { signal: task.signal, sessionScope: task.sessionScope });
    try {
      return await task.save(() => persist(thumbnail));
    } catch (err) {
      if (path && !task.saved) await removeUploadedFile(path, undefined, task.sessionScope).catch(() => {});
      throw err;
    }
  }

  async function handleFileUpload(e) {
    const input = e.target;
    const file = input.files[0];
    input.value = '';
    if (!file) return;

    await runImport(async (task, report) => {
      const { signal } = task;
      const fileType = file.type.includes('pdf') ? 'pdf' : 'image';
      // Prepare locally first: conversion failures/cancellation leave no upload.
      report({ step: 'preview' });
      const pdf = fileType === 'image'
        ? { images: [await readBlobAsDataURL(file, signal)] }
        : await convertPdfToImages(file, pdfPageProgress(report), undefined, signal);
      const pages = pdf.images;
      signal.throwIfAborted();
      if (!pages.length) throw new Error('파일에서 페이지를 읽지 못했어요.');
      setWarning(largePdfWarning(pages.length));
      report({ step: 'thumbnail' });
      const preview = await makeThumbnailBlob(pages[0], signal);
      const ocrData = withPdfText(await ocrAllPages(pages, pageProgress(report, 'ocr', pages.length), signal), pdf);
      signal.throwIfAborted();
      report({ step: 'upload' });
      const uploaded = await uploadFile(file, undefined, signal, task.sessionScope);
      task.trackUpload(uploaded.path);
      signal.throwIfAborted();
      report({ step: 'save' });
      await saveWithThumbnail(task, preview, thumbnail => createSource({
        title: title || file.name,
        type: fileType,
        file_path: uploaded.url,
        thumbnail,
        pages: JSON.stringify(pages),
        ocr_data: ocrData,
      }, task.sessionScope));
    });
  }

  // A preview also checks whether Instagram makes the video publicly playable.
  async function handleLinkChange(inputUrl) {
    const seq = ++linkSeqRef.current;
    const pasted = extractUrl(inputUrl);
    const media = classifyMediaUrl(pasted);
    setUrl(media?.provider === 'instagram' && isInstagramLoginUrl(pasted) ? media.canonicalUrl : inputUrl);
    setError('');
    setYoutubePreview(null);
    setInstagramPreview(null);
    setInstagramPreviewError('');
    previewAbort.current?.abort();
    setVideoCaptions(null);
    setCaptionStatus('');
    setVideoDuration(0);
    // Clear any previously auto-filled title so a new URL doesn't keep the old title.
    // A discovery-forced title (forcedTitleRef) is kept — it's the real content title.
    if (!titleEdited.current && !forcedTitleRef.current) setTitle('');

    if (media?.provider === 'instagram') {
      const controller = new AbortController();
      previewAbort.current = controller;
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]);
        const info = await getInstagramPlayback(media.canonicalUrl, signal);
        if (seq !== linkSeqRef.current || controller.signal.aborted) return;
        const label = info.title || (info.author ? `@${info.author}의 영상` : '인스타그램 영상');
        setInstagramPreview({ title: label, author: info.author, thumbnail: info.thumbnail });
        setVideoDuration(info.duration);
        if (!titleEdited.current && !forcedTitleRef.current) setTitle(label);
      } catch (err) {
        if (seq !== linkSeqRef.current || controller.signal.aborted) return;
        setInstagramPreviewError(userFacingMessage(err, { fallback: '인스타그램 영상을 확인하지 못했어요. 다시 시도해 주세요.' }));
      }
      return;
    }
    if (media?.provider !== 'youtube') return;
    const videoId = media.id;

    try {
      setCaptionStatus('loading');
      // Resolves (with fallback metadata) when the lookup itself is flaky; throws only
      // when YouTube says this id is not a video.
      const metadata = await getYouTubeMetadata(videoId);
      if (seq !== linkSeqRef.current) return; // a newer URL was entered; ignore stale response
      setYoutubePreview({
        videoId,
        title: metadata.title,
        author: metadata.author,
        authorUrl: metadata.author_url,
        thumbnail: metadata.thumbnail_url_hq,
        channelId: null, // filled from the captions/InnerTube response below
        duration: 0,
      });
      if (!titleEdited.current && !forcedTitleRef.current) setTitle(metadata.title);

      try {
        const savedCaptions = await getSavedYouTubeCaptions(videoId);
        if (seq !== linkSeqRef.current) return;
        const captions = savedCaptions || await fetchYouTubeCaptions(videoId);
        if (seq !== linkSeqRef.current) return; // stale response, discard
        setVideoDuration(captions.durationSec || 0);
        // Capture channelId + duration whether or not captions exist, so the shelf
        // never has to re-resolve this video and Whisper can quote an exact cost.
        setYoutubePreview((prev) =>
          prev ? { ...prev, channelId: captions.channelId || null, duration: captions.durationSec || 0 } : prev
        );
        if (captions.segments.length > 0) {
          setVideoCaptions(captions);
          setCaptionStatus('found');
        } else {
          setCaptionStatus('not_found');
        }
      } catch {
        // 자막 '불러오기 실패' — '자막 없음'으로 위장하지 않고 실패로 명확히 표시(반려).
        if (seq !== linkSeqRef.current) return;
        setCaptionStatus('error');
        setError('유튜브에서 자막을 불러오지 못했어요.');
      }
    } catch (err) {
      if (seq !== linkSeqRef.current) return;
      if (err?.code === 'video_not_found') {
        setCaptionStatus('');
        setError('이 주소에서 유튜브 영상을 찾지 못했어요. 영상 링크가 맞는지 확인해 주세요.');
        return;
      }
      setCaptionStatus('error');
      setError('유튜브 정보를 불러오지 못했어요. 링크를 확인하고 다시 시도해 주세요.');
    }
  }

  async function saveYoutube(task, report) {
    report({ step: 'saveYoutube' });
    task.isVideo = true;
    await task.save(() => createYouTubeSource({
      title: title || youtubePreview.title,
      youtubeData: {
        video_id: youtubePreview.videoId,
        channel: youtubePreview.author,
        channel_id: youtubePreview.channelId || undefined,
        author_url: youtubePreview.authorUrl || undefined,
        duration: youtubePreview.duration || undefined,
        has_captions: !!videoCaptions,
        caption_source: videoCaptions?.source || 'manual',
        thumbnail_url: youtubePreview.thumbnail,
      },
      captionsData: videoCaptions,
      toRead: fromShelf,
    }, task.sessionScope));
  }

  async function captureWeb(task, report) {
    // One step for the whole capture (screenshot, thumbnail, reading its text).
    report({ step: 'capture' });
    const { thumbnail: preview, ...capture } = await prepareWebCapture(link, undefined, task.signal);
    report({ step: 'save' });
    await saveWithThumbnail(task, preview, thumbnail => createSource({
      ...capture,
      thumbnail,
      title: title || link,
      file_path: link,
      to_read: fromShelf,
    }, task.sessionScope));
  }

  // Keep the canonical post URL for the official embed alongside any generated captions.
  async function saveVideoLink(task, report) {
    const post = classifyMediaUrl(link);
    task.isVideo = true;
    report({ step: 'save' });
    let thumbnail = null;
    if (instagramPreview?.thumbnail) {
      const signal = AbortSignal.any([task.signal, AbortSignal.timeout(3500)]);
      try {
        const response = await fetch(instagramPreview.thumbnail, { signal, credentials: 'omit' });
        if (response.ok) {
          const blobUrl = URL.createObjectURL(await response.blob());
          try { thumbnail = await makeThumbnailBlob(blobUrl, signal); }
          finally { URL.revokeObjectURL(blobUrl); }
        }
      } catch { task.signal.throwIfAborted(); }
    }
    await saveWithThumbnail(task, thumbnail, stored => createSource({
      title: title || instagramPreview?.title || '인스타그램 영상',
      type: 'url',
      file_path: post.canonicalUrl,
      ...(stored && { thumbnail: stored }),
      ...(videoCaptions && { captions_data: videoCaptions }),
      to_read: fromShelf,
    }, task.sessionScope));
  }

  // Fetch a remote PDF through the proxy. Only a link that turns out not to be a PDF
  // (415) is captured as a web page; size/quota/network failures are told to the user.
  async function savePdfFromUrl(task, report) {
    const { signal } = task;
    report({ step: 'fetchPdf' });
    let res;
    try {
      res = await apiFetch('/api/pdf-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: link }),
        signal,
        sessionScope: task.sessionScope,
      });
    } catch (err) {
      signal.throwIfAborted();
      throw new Error(pdfProxyMessage(0), { cause: err });
    }
    if (res.status === 415) {
      await captureWeb(task, report);
      return;
    }
    if (!res.ok) throw new Error(pdfProxyMessage(res.status, await res.json().catch(() => ({}))));
    const blob = await res.blob();
    signal.throwIfAborted();
    const file = new File([blob], `${title || 'document'}.pdf`, { type: 'application/pdf' });
    const pdf = await convertPdfToImages(file, pdfPageProgress(report), fromShelf ? OVERVIEW_PAGES : undefined, signal);
    const pages = pdf.images;
    signal.throwIfAborted();
    if (!pages.length) throw new Error('PDF에서 페이지를 읽지 못했어요.');
    setWarning(pdf.totalPages > pages.length
      ? `미리보기로 앞 ${pages.length}페이지만 담아요 (전체 ${pdf.totalPages}페이지).`
      : largePdfWarning(pages.length));
    report({ step: 'thumbnail' });
    const preview = await makeThumbnailBlob(pages[0], signal);
    const ocrData = withPdfText(await ocrAllPages(pages, pageProgress(report, 'ocr', pages.length), signal), pdf);
    report({ step: 'save' });
    await saveWithThumbnail(task, preview, thumbnail => createSource({
      title: title || 'PDF',
      type: 'pdf',
      file_path: link,
      thumbnail,
      pages: JSON.stringify(pages),
      ocr_data: ocrData,
      to_read: fromShelf,
    }, task.sessionScope));
  }

  // Routes by URL type so YouTube ≠ screenshot can never be mixed up.
  async function handleLinkSubmit(e) {
    e.preventDefault();
    if (loginPage) return;
    if (!link) {
      setError(url.trim() ? '붙여넣은 내용에서 링크를 찾지 못했어요.' : '링크를 입력해 주세요');
      return;
    }
    if (linkKind === 'youtube') {
      if (!youtubePreview) {
        setError('유튜브 정보를 불러오는 중이거나 유효하지 않은 링크예요. 잠시 후 다시 시도해 주세요.');
        return;
      }
      await runImport(saveYoutube);
    } else if (linkKind === 'embed') {
      await runImport(saveVideoLink);
    } else if (linkKind === 'pdf') {
      await runImport(savePdfFromUrl);
    } else {
      await runImport(captureWeb);
    }
  }

  async function handleWhisperTranscribe() {
    const instagram = media?.provider === 'instagram';
    if (!instagram && !youtubePreview) return;
    const seq = linkSeqRef.current;

    await runImport(async (task, report) => {
      if (instagram) report({ step: 'instagram' });
      let result;
      try {
        result = instagram ? await transcribeInstagram(media.canonicalUrl, task.signal, task.sessionScope) : await transcribeYouTubeCaptions(
          youtubePreview.videoId, 'en', report, videoDuration, task.signal, task.sessionScope
        );
      } catch (err) {
        task.signal.throwIfAborted();
        if (instagram) throw err;
        throw new Error(mapWhisperError(err), { cause: err });
      }
      task.signal.throwIfAborted();
      if (seq !== linkSeqRef.current) return;
      if (!result?.segments?.length) throw new Error('이 영상에서 알아들을 수 있는 말소리를 찾지 못했어요.');
      if (result.duration > 0) {
        setVideoDuration(result.duration);
        setYoutubePreview(prev => prev && { ...prev, duration: result.duration });
      }
      setVideoCaptions(result);
      setCaptionStatus('found');
    }, false, 'transcribe');
  }

  async function handleCaptionFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await runImport(async (task) => {
      if (file.size > 2 * 1024 * 1024) throw new Error('2MB 이하의 SRT 자막 파일을 선택해 주세요.');
      const captions = parseSrt(await file.text());
      task.signal.throwIfAborted();
      setVideoCaptions(captions);
      setCaptionStatus('found');
    }, false, 'captions');
  }

  function handleClose() {
    linkSeqRef.current++;
    setLoading(false);
    setCancelling(false);
    setLoadingStatus(null);
    setLoadingKind(null);
    setUrl('');
    setTitle('');
    setError('');
    setWarning('');
    titleEdited.current = false;
    setYoutubePreview(null);
    setInstagramPreview(null);
    setInstagramPreviewError('');
    previewAbort.current?.abort();
    setVideoCaptions(null);
    setCaptionStatus('');
    setVideoDuration(0);
    setActiveTab('file');
    kindOverrideRef.current = null;
    forcedTitleRef.current = null;
    onClose();
  }

  // Accidental overlay taps keep progress; explicit cancel/close stops the task.
  function handleOverlayClick() {
    if (loading) return;
    handleClose();
  }

  function handleCloseButton() {
    cancelImport(true);
  }

  // The optional title. One field, placed per tab (see where it is rendered).
  function titleField(label) {
    return (
      <div className="input-group">
        <label htmlFor="source-title">{label}</label>
        <input
          id="source-title"
          type="text"
          disabled={loading}
          value={title}
          onChange={(e) => { setTitle(e.target.value); titleEdited.current = true; }}
          placeholder="제목 입력"
        />
      </div>
    );
  }

  // Errors and warnings sit right under the field they are about, so they stay in
  // view on a phone instead of scrolling off above the form.
  function fieldFeedback(errorId) {
    return (
      <>
        {error && <p id={errorId} className="file-hint" role="alert"><span className="text-error">{error}</span></p>}
        {warning && <p className="file-hint"><span className="text-warning">{warning}</span></p>}
      </>
    );
  }

  return (
    <div className="modal-overlay" onClick={handleOverlayClick}>
      <div
        ref={dialogRef}
        className="modal-content"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-source-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 id="add-source-title"><TranslatableText textKey="addSource.addNewSource">Add New Source</TranslatableText></h2>
          <button className="modal-close" onClick={handleCloseButton} aria-label={loading ? '작업 취소하고 닫기' : '닫기'}>
            ✕
          </button>
        </div>

        <div className="modal-tabs">
          <button
            className={`tab ${activeTab === 'file' ? 'active' : ''}`}
            disabled={loading}
            onClick={() => setActiveTab('file')}
          >
            <TranslatableText textKey="addSource.uploadFile">Upload File</TranslatableText>
          </button>
          <button
            className={`tab ${activeTab === 'link' ? 'active' : ''}`}
            disabled={loading}
            onClick={() => setActiveTab('link')}
          >
            <TranslatableText textKey="addSource.pasteLink">Paste a Link</TranslatableText>
          </button>
        </div>

        <div className="modal-body">
          {loading && (() => {
            const { label, percent } = formatStep(loadingStatus);
            return (
              <div className="prepare-progress">
                {loadingKind === 'transcribe' && !cancelling ? (
                  <TranscriptionProgress progress={loadingStatus} />
                ) : (
                  <>
                    <div className="prepare-progress-bar">
                      <div
                        className={`prepare-progress-fill${percent == null ? ' indeterminate' : ''}`}
                        style={percent != null ? { width: `${percent}%` } : undefined}
                      />
                    </div>
                    <div className="prepare-progress-label" role="status">
                      <span>{label}</span>
                      {percent != null && <span>{percent}%</span>}
                    </div>
                  </>
                )}
                <button type="button" className="prepare-cancel-button" onClick={() => cancelImport()} disabled={cancelling}>
                  {cancelling ? '취소하는 중…' : '작업 취소'}
                </button>
              </div>
            );
          })()}

          {/* A file import starts the moment a file is picked, so its title comes first. */}
          {activeTab === 'file' && titleField('제목 (선택, 비워두면 파일 이름)')}

          {activeTab === 'file' && (
            <div className="file-upload-area">
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,image/*"
                onChange={handleFileUpload}
                hidden
              />
              <button
                className="file-select-button"
                onClick={() => fileInputRef.current?.click()}
                disabled={loading}
                aria-describedby={error ? 'file-error' : undefined}
              >
                {loading ? '준비 중…' : <TranslatableText textKey="addSource.selectFile">Select PDF or Image</TranslatableText>}
              </button>
              {fieldFeedback('file-error')}
              <p className="file-hint">
                <TranslatableText textKey="addSource.supportedFormats">Supports PDF, PNG, JPG</TranslatableText>
              </p>
            </div>
          )}

          {activeTab === 'link' && (
            <form onSubmit={handleLinkSubmit}>
              <div className="input-group">
                <label htmlFor="link-url"><TranslatableText textKey="addSource.linkLabel">Link</TranslatableText></label>
                {/* Text, not type="url": pasted share text and scheme-less links ("youtu.be/…")
                    are valid input here, and the browser's URL check would refuse them. */}
                <input
                  id="link-url"
                  type="text"
                  inputMode="url"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  disabled={loading}
                  value={url}
                  onChange={(e) => {
                    // Manual edit drops the discovery hints so sniffing takes over.
                    kindOverrideRef.current = null;
                    forcedTitleRef.current = null;
                    handleLinkChange(e.target.value);
                  }}
                  placeholder="유튜브·인스타그램·PDF·웹페이지 주소"
                  required
                  aria-invalid={error || loginPage ? true : undefined}
                  aria-describedby={error || loginPage ? 'link-error' : undefined}
                />
                {fieldFeedback('link-error')}
              </div>

              {/* 링크 종류 자동 안내 */}
              {loginPage ? <p id="link-error" className="file-hint add-source-note text-error" role="alert">
                인스타그램 로그인 페이지예요. 릴스나 게시물에서 ‘링크 복사’를 눌러 주소를 붙여넣어 주세요.
              </p> : retryPreview ? (
                !error && !loading && <p className="file-hint add-source-note" role="status">{instagramPreviewError}</p>
              ) : <p className={`file-hint link-kind-hint${isYoutube || isInstagram ? ' is-recognized' : ''}`}>
                {url.trim()
                  ? (linkKind === 'youtube'
                    ? (captionStatus === 'found' ? '유튜브 영상이에요. 자막과 함께 저장해요.' : '유튜브 영상이에요.')
                    : linkKind === 'embed'
                      ? (videoCaptions ? '인스타그램 영상이에요. 자막과 함께 저장해요.' : '인스타그램 영상이에요.')
                      : linkKind === 'pdf'
                        ? 'PDF 문서예요. 페이지를 담아 문서로 저장해요.'
                        : '웹페이지예요. 화면을 담아 두면 단어와 문장을 눌러 익힐 수 있어요.')
                  : '유튜브·인스타그램·PDF·웹 링크를 붙여넣으면 종류에 맞게 저장돼요.'}
              </p>}

              {/* 영상 미리보기와 자막 상태 */}
              {(isYoutube || isInstagram) && (preview || videoCaptions) && (
                <div className="youtube-preview">
                  {preview?.thumbnail && <span className="youtube-preview-thumb">
                    <SkeletonImage src={preview.thumbnail} alt="" />
                  </span>}
                  <div className="youtube-preview-meta">
                    <p className="youtube-preview-title">{preview?.title || '인스타그램 영상'}</p>
                    <p className="youtube-preview-author">{preview?.author}</p>
                    <p className="youtube-preview-status" data-status={captionStatus} role="status">
                      {captionStatus === 'loading' && '자막 확인 중…'}
                      {captionStatus === 'found' && `자막 ${captionCount}줄`}
                      {captionStatus === 'not_found' && '가져올 수 있는 자막 없음'}
                      {captionStatus === 'error' && (loadingKind === 'transcribe' ? '음성 인식으로 새 자막을 만드는 중이에요' : '자막을 불러오지 못했어요')}
                    </p>
                  </div>
                </div>
              )}

              {/* Optional, and prefilled from the video's own title, so it follows the link. */}
              {!loginPage && titleField('제목 (선택)')}

              {/* 액션 버튼 */}
              {loginPage ? null : isYoutube || isInstagram ? (
                captionStatus === 'loading' ? (
                  <button type="button" className="submit-button" disabled>자막 확인 중…</button>
                ) : (
                  <>
                    {(retryPreview || (isYoutube && captionStatus === 'error')) && (
                      <button
                        type="button"
                        className="submit-button is-secondary"
                        onClick={() => handleLinkChange(url)}
                        disabled={loading}
                      >
                        {retryPreview ? '인스타그램 영상 다시 확인' : '자막 다시 불러오기'}
                      </button>
                    )}
                    {needsCaptions && !retryPreview && (isInstagram || isWhisperAvailable()) && (
                      <>
                        {isYoutube && videoDuration > 25 * 60 && (
                          <p className="file-hint add-source-note">
                            긴 영상({Math.round(videoDuration / 60)}분)은 여러 조각으로 나눠 자막을 만들어요. 시간이 조금 걸릴 수 있어요.
                          </p>
                        )}
                        <button
                          type="button"
                          className="submit-button is-ai"
                          onClick={handleWhisperTranscribe}
                          disabled={loading || checkingInstagram}
                        >
                          {checkingInstagram ? '영상 확인 중…' : loading && loadingKind === 'transcribe' ? '자막 만드는 중…' : '음성 인식으로 자막 만들기'}
                        </button>
                      </>
                    )}
                    <button
                      type="submit"
                      className="submit-button"
                      disabled={loading || (isYoutube && !youtubePreview)}
                    >
                      {loading && loadingKind === 'save'
                        ? '저장 중…'
                        : retryPreview ? '링크만 저장' : (needsCaptions ? '자막 없이 저장' : '저장')}
                    </button>
                    {needsCaptions && (
                      <details className="file-hint">
                        <summary>가지고 있는 자막 파일 사용</summary>
                        <div className="input-group">
                          <label htmlFor="caption-file">영어 자막 파일 (SRT)</label>
                          <input id="caption-file" type="file" accept=".srt" disabled={loading} onChange={handleCaptionFile} />
                        </div>
                      </details>
                    )}
                  </>
                )
              ) : (
                <button
                  type="submit"
                  className="submit-button"
                  disabled={loading || !url.trim()}
                >
                  {loading
                    ? '저장 중…'
                    : linkKind === 'pdf'
                      ? 'PDF 저장'
                      : <TranslatableText textKey="addSource.capture">Capture</TranslatableText>}
                </button>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
