// Durable transcript rows -> SPA items. Pure: no DOM and no app state.
import { MAX_TOOL_OUTPUT } from '../lib/constants.js?v=28';
import { normalizeQuestions, newQuestionDraft, parseQuestionOutput } from './question.js?v=28';

export function normalizeHistoryItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  var kind = raw.kind;
  var ts = Number(raw.ts) || 0;
  if (kind === 'user') {
    var userAttachments = [];
    if (Array.isArray(raw.attachments)) {
      raw.attachments.forEach(function (attachment) {
        if (!attachment || attachment.name === undefined) return;
        var entry = {
          name: String(attachment.name),
          size: Number(attachment.size) || 0,
          mediaType: attachment.mediaType ? String(attachment.mediaType) : '',
          path: attachment.path ? String(attachment.path) : '',
          relativePath: attachment.relativePath
            ? String(attachment.relativePath)
            : ''
        };
        userAttachments.push(entry);
      });
    }
    return {
      kind: 'user',
      id: raw.id || 'u-' + ts,
      text: raw.text == null ? '' : String(raw.text),
      ts: ts,
      attachments: userAttachments.length ? userAttachments : null
    };
  }
  if (kind === 'assistant') {
    return {
      kind: 'assistant',
      id: raw.id || 'a-' + ts,
      text: raw.text == null ? '' : String(raw.text),
      ts: ts
    };
  }
  if (kind === 'tool') {
    var rawQuestionPayload = raw.question;
    var hasQuestionPayload =
      rawQuestionPayload &&
      (Array.isArray(rawQuestionPayload.questions)
        ? rawQuestionPayload.questions.length > 0
        : raw.name === 'ask_user_question');
    if (rawQuestionPayload && hasQuestionPayload) {
      var historyQuestions = normalizeQuestions(rawQuestionPayload.questions);
      var parsedHistory = parseQuestionOutput(raw.output);
      var historyPending =
        !!parsedHistory && parsedHistory.pending === true && !!raw.callId;
      var historyOutcome = raw.ok === false
        ? 'unavailable'
        : historyPending
          ? 'pending'
          : parsedHistory && parsedHistory.outcome === 'declined'
            ? 'declined'
            : parsedHistory && parsedHistory.outcome === 'unavailable'
              ? 'unavailable'
              : 'answered';
      return {
        kind: 'question',
        id: raw.id || 'tool:' + (raw.callId || ts),
        sessionId: null,
        callId: raw.callId || raw.question.callId || null,
        requestId: raw.requestId || raw.question.requestId || null,
        title: raw.title || '',
        questions: historyQuestions,
        draft: newQuestionDraft(historyQuestions),
        index: 0,
        error: null,
        continued: historyPending,
        showPlan: false,
        status: historyOutcome,
        outcome: historyOutcome === 'pending' ? null : historyOutcome,
        resolvedAnswers: parsedHistory ? parsedHistory.answers : null,
        rawOutput: raw.output == null ? '' : String(raw.output).slice(0, MAX_TOOL_OUTPUT),
        readOnly: historyOutcome !== 'pending',
        fromHistory: true,
        ts: ts
      };
    }
    return {
      kind: 'tool',
      id: raw.id || 'tool:' + (raw.callId || ts),
      callId: raw.callId || null,
      name: raw.name || 'tool',
      title: raw.title || '',
      argsPreview: raw.argsPreview || '',
      detail: raw.detail || null,
      output: raw.output == null ? '' : String(raw.output).slice(0, MAX_TOOL_OUTPUT),
      diff: raw.diff || null,
      ok: raw.ok === undefined || raw.ok === null ? null : !!raw.ok,
      durationMs:
        typeof raw.durationMs === 'number' ? raw.durationMs : null,
      ts: ts,
      expanded: false
    };
  }
  if (kind === 'error') {
    return {
      kind: 'error',
      id: raw.id || 'e-' + ts,
      text: raw.text == null ? '' : String(raw.text),
      ts: ts
    };
  }
  if (kind === 'system') {
    return {
      kind: 'system',
      id: raw.id || 's-' + ts,
      text: raw.text == null ? '' : String(raw.text),
      ts: ts
    };
  }
  return null;
}
