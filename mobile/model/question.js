// Question wire model: normalization, draft state and the answer batch rules.
// No DOM and no app state; the renderer in app.js owns presentation.

export const QUESTION_STATUS_READY = {
  pending: true,
  submitting: true,
  waiting: true
};

export const QUESTION_RECOMMENDED_SUFFIX = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i;

export function normalizeQuestions(list) {
  var out = [];
  if (!Array.isArray(list)) return out;
  list.forEach(function (raw, index) {
    if (!raw || typeof raw !== 'object') return;
    var id = raw.id === null || raw.id === undefined ? 'q' + index : String(raw.id);
    var options = [];
    (Array.isArray(raw.options) ? raw.options : []).forEach(function (opt) {
      if (typeof opt === 'string') {
        options.push({ label: opt, description: '' });
        return;
      }
      if (!opt || opt.label === null || opt.label === undefined) return;
      options.push({
        label: String(opt.label),
        description: opt.description ? String(opt.description) : ''
      });
    });
    var question = {
      id: id,
      question: raw.question ? String(raw.question) : '',
      header: raw.header ? String(raw.header) : '',
      detail: raw.detail ? String(raw.detail) : '',
      multiSelect: raw.multiSelect === true || raw.multi_select === true,
      options: options
    };
    if (raw.intent && typeof raw.intent === 'object') {
      question.intent = {
        kind: raw.intent.kind ? String(raw.intent.kind) : '',
        approve: raw.intent.approve ? String(raw.intent.approve) : '',
        reject: raw.intent.reject ? String(raw.intent.reject) : '',
        always: raw.intent.always ? String(raw.intent.always) : ''
      };
    }
    out.push(question);
  });
  return out;
}

export function parseRecommendedLabel(label) {
  var text = String(label === null || label === undefined ? '' : label);
  if (QUESTION_RECOMMENDED_SUFFIX.test(text)) {
    return { label: text.replace(QUESTION_RECOMMENDED_SUFFIX, ''), recommended: true };
  }
  return { label: text, recommended: false };
}

export function recommendedOptions(q) {
  var labels = (q && q.options ? q.options : []).map(function (opt) {
    return opt.label;
  });
  var candidates = q && q.multiSelect === true ? labels : labels.slice(0, 1);
  return candidates.filter(function (label) {
    return parseRecommendedLabel(label).recommended;
  });
}

export function normalizeAnswers(list) {
  var out = [];
  if (!Array.isArray(list)) return out;
  list.forEach(function (raw) {
    if (!raw || typeof raw !== 'object') return;
    if (raw.id === null || raw.id === undefined) return;
    var selected = [];
    if (Array.isArray(raw.selected)) {
      raw.selected.forEach(function (label) {
        if (label !== null && label !== undefined) selected.push(String(label));
      });
    } else if (typeof raw.selected === 'string' && raw.selected) {
      selected.push(raw.selected);
    }
    var answer = { id: String(raw.id), selected: selected };
    if (raw.custom !== null && raw.custom !== undefined && String(raw.custom).trim()) {
      answer.custom = String(raw.custom);
    }
    out.push(answer);
  });
  return out;
}

export function parseQuestionOutput(output) {
  if (output === null || output === undefined) return null;
  var text = String(output).trim();
  if (!text) return null;
  var parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    var braceStart = text.indexOf('{');
    var braceEnd = text.lastIndexOf('}');
    if (braceStart >= 0 && braceEnd > braceStart) {
      try {
        parsed = JSON.parse(text.slice(braceStart, braceEnd + 1));
      } catch (err2) {
        parsed = null;
      }
    }
    if (!parsed) {
      var arrStart = text.indexOf('[');
      var arrEnd = text.lastIndexOf(']');
      if (arrStart >= 0 && arrEnd > arrStart) {
        try {
          parsed = JSON.parse(text.slice(arrStart, arrEnd + 1));
        } catch (err3) {
          parsed = null;
        }
      }
    }
  }
  if (parsed === null || parsed === undefined) return null;
  var outcome = null;
  var list = null;
  /* A timed call whose foreground window closed records `{ pending: true }`;
     it is still answerable through the call id, not an answered question. */
  var pending = !!(parsed && typeof parsed === 'object' && parsed.pending === true);
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && Array.isArray(parsed.answers)) {
    list = parsed.answers;
    if (parsed.outcome) outcome = String(parsed.outcome);
  } else if (parsed && parsed.selected !== undefined) {
    list = [parsed];
  } else if (parsed && typeof parsed === 'object' && parsed.outcome) {
    outcome = String(parsed.outcome);
  }
  return { answers: normalizeAnswers(list), outcome: outcome, pending: pending };
}

export function emptyQuestionDraft(q) {
  return { selected: recommendedOptions(q), custom: '', skipped: false };
}

export function newQuestionDraft(questions) {
  var draft = {};
  (questions || []).forEach(function (q) {
    draft[q.id] = emptyQuestionDraft(q);
  });
  return draft;
}

export function ensureQuestionDraft(item, q) {
  if (!item.draft) item.draft = {};
  if (!item.draft[q.id]) item.draft[q.id] = emptyQuestionDraft(q);
  return item.draft[q.id];
}

export function answeredDraft(draft) {
  return !!(
    draft &&
    ((draft.selected && draft.selected.length) ||
      String(draft.custom || '').trim())
  );
}

export function completedDraft(draft) {
  return !!draft && (answeredDraft(draft) || draft.skipped === true);
}

export function questionIndex(item) {
  var count = item.questions.length;
  var index = typeof item.index === 'number' ? item.index : 0;
  if (!Number.isFinite(index) || index < 0) index = 0;
  if (index > count - 1) index = count - 1;
  return count > 0 ? index : 0;
}

export function currentQuestion(item) {
  return item.questions[questionIndex(item)] || null;
}

export function currentDraft(item) {
  var q = currentQuestion(item);
  return q ? ensureQuestionDraft(item, q) : null;
}

export function firstIncompleteQuestion(item) {
  for (var i = 0; i < item.questions.length; i += 1) {
    if (!completedDraft(ensureQuestionDraft(item, item.questions[i]))) return i;
  }
  return -1;
}

export function isQuestionReady(item) {
  return !!(item && QUESTION_STATUS_READY[item.status]);
}

export function questionKey(item) {
  if (item.requestId) return 'r:' + item.requestId;
  if (item.callId) return 'c:' + item.callId;
  return 'i:' + item.id;
}

export function firstQuestionText(questions) {
  if (!questions || !questions.length) return 'Question from Harness';
  return questions[0].question || 'Question from Harness';
}

export function formatQuestionsText(questions) {
  return (questions || [])
    .map(function (q, index) {
      var lines = [index + 1 + '. ' + (q.question || 'Question')];
      q.options.forEach(function (opt) {
        lines.push(
          '   - ' + opt.label + (opt.description ? ' — ' + opt.description : '')
        );
      });
      return lines.join('\n');
    })
    .join('\n\n');
}

export function answerForQuestion(item, question, index) {
  var answers = item.resolvedAnswers || [];
  for (var i = 0; i < answers.length; i++) {
    if (answers[i].id === question.id) return answers[i];
  }
  if (Number.isInteger(index) && answers[index]) return answers[index];
  return null;
}

export function answerSummary(item, question, index) {
  var answer = answerForQuestion(item, question, index);
  if (!answer) {
    if (item.outcome === 'declined') return 'Skipped';
    if (item.outcome === 'unavailable' || item.outcome === 'continued') return 'No answer';
    var draft = item.draft && item.draft[question.id];
    if (draft && draft.skipped === true) return 'Skipped';
    /* Only a live draft can stand in for a missing record; a settled card's
       implicit recommended preselection is not what the user answered. */
    if (draft && !item.readOnly) {
      var parts = [];
      if (draft.selected && draft.selected.length) {
        parts.push(draft.selected.join(', '));
      }
      if (String(draft.custom || '').trim()) {
        parts.push('Other: ' + String(draft.custom).trim());
      }
      if (parts.length) return parts.join(' · ');
    }
    return 'Answered';
  }
  var selected = [];
  if (answer.selected && answer.selected.length) {
    selected.push(answer.selected.join(', '));
  }
  if (answer.custom) selected.push('Other: ' + answer.custom);
  return selected.length ? selected.join(' · ') : 'Skipped';
}

export function formatAnswersText(item) {
  var lines = [];
  (item.questions || []).forEach(function (q, index) {
    lines.push(
      index + 1 + '. ' + (q.question || 'Question') + '\n   → ' + answerSummary(item, q, index)
    );
  });
  if (!lines.length && item.resolvedAnswers && item.resolvedAnswers.length) {
    item.resolvedAnswers.forEach(function (answer) {
      var value = answer.selected.length
        ? answer.selected.join(', ')
        : answer.custom || 'Answered';
      lines.push(answer.id + ': ' + value);
    });
  }
  return lines.join('\n\n');
}

export function buildQuestionAnswers(item) {
  return item.questions.map(function (q) {
    var draft = ensureQuestionDraft(item, q);
    if (draft.skipped === true) return { id: q.id, selected: [] };
    var custom = String(draft.custom || '').trim();
    var selected = (draft.selected || []).slice();
    if (custom) {
      return {
        id: q.id,
        selected: q.multiSelect === true ? selected : [],
        custom: custom
      };
    }
    return { id: q.id, selected: selected };
  });
}

export function questionFeedback(item) {
  return item.error ? String(item.error) : '';
}

export function questionFeedbackId(item) {
  return 'qf-' + String(item.id).replace(/[^a-zA-Z0-9_-]/g, '');
}

export function planReviewOf(item) {
  if (!item || item.questions.length !== 1) return null;
  var q = item.questions[0];
  var intent = q.intent;
  if (!intent || intent.kind !== 'plan-review' || !q.detail) return null;
  if (q.multiSelect === true) return null;
  var options = q.options || [];
  if (options.length > 2) return null;
  var approve = null;
  options.forEach(function (opt) {
    if (opt.label === intent.approve) approve = opt;
  });
  if (!approve) return null;
  return { question: q, approve: approve, plan: q.detail };
}
