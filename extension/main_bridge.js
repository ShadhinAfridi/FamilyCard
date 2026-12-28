// MAIN-world Vue/Vuetify bridge for Family Card Chrome Extension (fc.bhata.gov.bd)
// Listens for CustomEvents from ISOLATED-world content.js and safely interacts with Vue 2 / Vuetify 2 instances.
(function () {
  if (typeof window === 'undefined' || window.__fcExtMainBridgeBound) return;
  window.__fcExtMainBridgeBound = true;

  function normalizeBn(str) {
    if (!str) return '';
    return String(str)
      .normalize('NFC')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normOptionText(str) {
    return normalizeBn(str).replace(/[\/\s\u0981]+/g, '').trim();
  }

  function isAntonymConflict(itemNorm, candNorm) {
    if (!itemNorm || !candNorm) return false;
    // Guard against Bangla negative prefix 'অ' (e.g., 'কৃষি' must not match 'অকৃষি', 'বিবাহিত' != 'অবিবাহিত')
    if (!candNorm.startsWith('অ')) {
      let idx = itemNorm.indexOf(candNorm);
      while (idx !== -1) {
        if (idx > 0 && itemNorm.charAt(idx - 1) === 'অ') return true;
        idx = itemNorm.indexOf(candNorm, idx + 1);
      }
    }
    // Guard against Bangla negative suffix 'নয়' / 'নয়' (e.g., 'প্রযোজ্য' must not match 'প্রযোজ্য নয়')
    if (!/(?:নয়|নয়)(?:\s|$)/.test(candNorm) && /(?:নয়|নয়)(?:\s|$|\)|।)/.test(itemNorm)) {
      return true;
    }
    return false;
  }

  function looseBranchKey(str) {
    return normalizeBn(str)
      .replace(/\u09DC/g, '\u09A1')
      .replace(/\u09DD/g, '\u09A2')
      .replace(/\u09DF/g, '\u09AF')
      .replace(/\u09BC/g, '')
      .replace(/\s*শাখা\s*/g, '')
      .replace(/[\s\-_,.'’"()]+/g, '')
      .toLowerCase();
  }

  function findVueComponent(el, wantSelect) {
    if (!el) return null;
    const candidates = [];
    if (wantSelect) {
      if (el.classList && el.classList.contains('v-select')) candidates.push(el);
      if (el.querySelector) {
        const innerSel = el.querySelector('.v-select');
        if (innerSel) candidates.push(innerSel);
      }
      if (el.closest) {
        const upSel = el.closest('.v-select');
        if (upSel) candidates.push(upSel);
      }
    }
    if (el.classList && el.classList.contains('v-input')) candidates.push(el);
    if (el.querySelector) {
      const innerInp = el.querySelector('.v-input');
      if (innerInp) candidates.push(innerInp);
    }
    if (el.closest) {
      const upInp = el.closest('.v-input');
      if (upInp) candidates.push(upInp);
    }
    candidates.push(el);

    for (const node of candidates) {
      const vm = node && node.__vue__;
      if (vm) return vm;
    }
    return null;
  }

  function isVmInteractive(vm) {
    if (!vm) return false;
    if (vm.disabled || vm.readonly || vm.isDisabled || vm.isReadonly) return false;
    return true;
  }

  function getVmItemText(vm, item) {
    try {
      if (typeof vm.getText === 'function') {
        const t = vm.getText(item);
        if (t !== undefined && t !== null) return String(t);
      }
    } catch (_) {}
    if (item === null || item === undefined) return '';
    if (typeof item === 'object') {
      const key = typeof vm.itemText === 'string' ? vm.itemText : 'text';
      const v = item[key] ?? item.text ?? item.name ?? item.label ?? item.title ?? item.value ?? '';
      return String(v);
    }
    return String(item);
  }

  function getVmItemValue(vm, item) {
    try {
      if (typeof vm.getValue === 'function') return vm.getValue(item);
    } catch (_) {}
    if (vm.returnObject || item === null || item === undefined || typeof item !== 'object') return item;
    const key = typeof vm.itemValue === 'string' ? vm.itemValue : 'value';
    return key in item ? item[key] : item;
  }

  function matchItemsForCandidate(vm, items, rawCand, looseMatch) {
    const cNorm = normalizeBn(rawCand);
    const cCompact = normOptionText(rawCand);
    if (!cNorm) return null;

    let best = null;
    for (const item of items) {
      if (item && typeof item === 'object' && item.disabled) continue;
      const txt = getVmItemText(vm, item);
      const tNorm = normalizeBn(txt);
      if (!tNorm) continue;
      if (tNorm === cNorm) return { item, text: txt };
    }
    for (const item of items) {
      if (item && typeof item === 'object' && item.disabled) continue;
      const txt = getVmItemText(vm, item);
      const tNorm = normalizeBn(txt);
      if (!tNorm) continue;
      if (normOptionText(txt) === cCompact) return { item, text: txt };
    }
    if (cNorm.length > 2) {
      for (const item of items) {
        if (item && typeof item === 'object' && item.disabled) continue;
        const txt = getVmItemText(vm, item);
        const tNorm = normalizeBn(txt);
        if (!tNorm) continue;
        if (tNorm.includes(cNorm) && !isAntonymConflict(tNorm, cNorm)) {
          best = { item, text: txt };
          break;
        }
      }
    }
    if (!best && looseMatch) {
      const cLoose = looseBranchKey(rawCand);
      if (cLoose) {
        for (const item of items) {
          if (item && typeof item === 'object' && item.disabled) continue;
          const txt = getVmItemText(vm, item);
          const tLoose = looseBranchKey(txt);
          if (tLoose && (tLoose === cLoose || tLoose.includes(cLoose) || cLoose.includes(tLoose))) {
            best = { item, text: txt };
            break;
          }
        }
      }
    }
    return best;
  }

  function parseDetail(ev) {
    const d = ev && ev.detail;
    if (!d) return null;
    if (typeof d === 'string') {
      try { return JSON.parse(d); } catch (_) { return null; }
    }
    return typeof d === 'object' ? d : null;
  }

  function findReqEl(reqId) {
    const id = String(reqId || '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
    try { return document.querySelector(`[data-fc-vue-req="${id}"]`); } catch (_) { return null; }
  }

  window.addEventListener('fc-ext-vue-select', (ev) => {
    const req = parseDetail(ev);
    if (!req || !req.reqId) return;
    const el = findReqEl(req.reqId);
    if (!el) return;

    const writeRes = (obj) => {
      try { el.setAttribute('data-fc-vue-res', JSON.stringify(obj)); } catch (_) {}
    };

    try {
      const vm = findVueComponent(el, true);
      if (!isVmInteractive(vm)) {
        writeRes({ ok: false, reason: 'unavailable_or_disabled' });
        return;
      }

      const items = Array.isArray(vm.computedItems) && vm.computedItems.length > 0
        ? vm.computedItems
        : (Array.isArray(vm.items) ? vm.items : []);
      if (!items.length) {
        writeRes({ ok: false, reason: 'no_items' });
        return;
      }

      const rawCands = Array.isArray(req.candidates) ? req.candidates : [req.candidates];
      const selectAll = Boolean(req.selectAllMatches && vm.multiple);
      const looseMatch = Boolean(req.looseMatch);

      if (selectAll) {
        const expanded = [];
        for (const rc of rawCands) {
          String(rc || '').split(/[,;]+/).map((s) => s.trim()).filter(Boolean).forEach((p) => {
            if (!expanded.includes(p)) expanded.push(p);
          });
        }
        const matched = [];
        const seen = new Set();
        for (const cand of expanded) {
          const hit = matchItemsForCandidate(vm, items, cand, looseMatch);
          if (hit && !seen.has(hit.item)) {
            seen.add(hit.item);
            matched.push(hit);
          }
        }
        if (!matched.length) {
          writeRes({ ok: false, reason: 'no_match' });
          return;
        }
        const vals = matched.map((m) => getVmItemValue(vm, m.item));
        if (typeof vm.setValue === 'function') {
          vm.setValue(vals);
          if (typeof vm.$emit === 'function') vm.$emit('change', vals);
        } else if (typeof vm.selectItem === 'function') {
          for (const m of matched) vm.selectItem(m.item);
        } else {
          vm.internalValue = vals;
          if (typeof vm.$emit === 'function') {
            vm.$emit('input', vals);
            vm.$emit('change', vals);
          }
        }
        if ('isMenuActive' in vm) vm.isMenuActive = false;
        writeRes({ ok: true, count: matched.length, text: matched.map((m) => m.text).join(', ') });
        return;
      }

      let hit = null;
      for (const cand of rawCands) {
        hit = matchItemsForCandidate(vm, items, cand, looseMatch);
        if (hit) break;
      }
      if (!hit) {
        writeRes({ ok: false, reason: 'no_match' });
        return;
      }

      if (typeof vm.selectItem === 'function') {
        vm.selectItem(hit.item);
      } else if (typeof vm.setValue === 'function') {
        const val = getVmItemValue(vm, hit.item);
        vm.setValue(val);
        if (typeof vm.$emit === 'function') vm.$emit('change', val);
      } else {
        const val = getVmItemValue(vm, hit.item);
        vm.internalValue = val;
        if (typeof vm.$emit === 'function') {
          vm.$emit('input', val);
          vm.$emit('change', val);
        }
      }
      if ('isMenuActive' in vm) vm.isMenuActive = false;
      writeRes({ ok: true, text: hit.text });
    } catch (err) {
      writeRes({ ok: false, reason: String(err && err.message || 'error') });
    }
  });

  function findDatepickerVue(el) {
    if (!el) return null;
    const dpWrap = el.closest ? el.closest('.keyboard-datepicker') : null;
    if (dpWrap && dpWrap.__vue__) return { wrap: dpWrap, vm: dpWrap.__vue__ };
    const vi = el.closest ? el.closest('.v-input') : null;
    let cur = (vi && vi.__vue__) || el.__vue__ || null;
    for (let depth = 0; cur && depth < 4; depth++) {
      const cel = cur.$el;
      const tag = String(cur.$options?._componentTag || cur.$options?.name || '').toLowerCase();
      if ((cel && cel.classList && cel.classList.contains('keyboard-datepicker')) || /datepicker|date-picker|keyboarddate/.test(tag)) {
        return { wrap: cel || dpWrap || vi, vm: cur };
      }
      cur = cur.$parent;
    }
    return dpWrap ? { wrap: dpWrap, vm: null } : null;
  }

  function syncVueValidationProviders(startVm, modelVal, domAnchor) {
    try {
      const visited = new Set();
      const candidates = [];
      let cur = startVm;
      for (let depth = 0; cur && depth < 5; depth++) {
        candidates.push(cur);
        cur = cur.$parent;
      }
      if (domAnchor) {
        let el = domAnchor;
        for (let depth = 0; el && depth < 5; depth++) {
          if (el.__vue__) candidates.push(el.__vue__);
          el = el.parentElement;
        }
      }
      for (const vm of candidates) {
        if (!vm || visited.has(vm)) continue;
        visited.add(vm);
        const isProvider = Boolean(
          typeof vm.syncValue === 'function' ||
          (typeof vm.validate === 'function' && ('errors' in vm || 'flags' in vm || 'invalid' in vm || 'failedRules' in vm))
        );
        if (!isProvider) continue;
        try { if (typeof vm.syncValue === 'function') vm.syncValue(modelVal); } catch (_) {}
        try { if (typeof vm.setFlags === 'function') vm.setFlags({ dirty: true, touched: true, changed: true, pristine: false }); } catch (_) {}
        try {
          if (typeof vm.validate === 'function') {
            const res = vm.validate(modelVal);
            if (res && typeof res.catch === 'function') res.catch(() => {});
          }
        } catch (_) {}
      }
    } catch (_) {}
  }

  window.addEventListener('fc-ext-vue-datepicker-check', (ev) => {
    const req = parseDetail(ev);
    if (!req || !req.reqId) return;
    const el = findReqEl(req.reqId);
    if (!el) return;
    const writeRes = (obj) => {
      try { el.setAttribute('data-fc-vue-res', JSON.stringify(obj)); } catch (_) {}
    };
    try {
      const dpInfo = findDatepickerVue(el);
      if (!dpInfo) {
        writeRes({ ok: true, inSync: true });
        return;
      }
      const outerSpanVal = dpInfo.wrap?.parentElement?.getAttribute?.('value');
      if (outerSpanVal !== null && outerSpanVal !== undefined) {
        writeRes({ ok: true, inSync: outerSpanVal === req.isoVal || outerSpanVal === req.displayVal });
        return;
      }
      if (dpInfo.vm) {
        const vmVal = dpInfo.vm.value ?? dpInfo.vm.$props?.value ?? dpInfo.vm.internalValue ?? dpInfo.vm.date ?? '';
        writeRes({ ok: true, inSync: vmVal === req.isoVal || vmVal === req.displayVal });
        return;
      }
      writeRes({ ok: true, inSync: true });
    } catch (_) {
      writeRes({ ok: true, inSync: true });
    }
  });

  window.addEventListener('fc-ext-vue-emit', (ev) => {
    const req = parseDetail(ev);
    if (!req || !req.reqId) return;
    const el = findReqEl(req.reqId);
    if (!el) return;

    const writeRes = (obj) => {
      try { el.setAttribute('data-fc-vue-res', JSON.stringify(obj)); } catch (_) {}
    };

    try {
      if (req.isDatepicker && req.displayVal && req.isoVal) {
        const vi = el.closest ? (el.closest('.v-input') || el) : el;
        const tfVm = vi && vi.__vue__;
        const dpInfo = findDatepickerVue(el);
        const dpWrap = dpInfo?.wrap || (el.closest ? el.closest('.keyboard-datepicker') : null);
        const dpVm = dpInfo?.vm || null;

        if (tfVm) {
          try {
            if ('lazyValue' in tfVm) tfVm.lazyValue = req.displayVal;
            if ('internalValue' in tfVm && typeof tfVm.internalValue !== 'object') {
              try { tfVm.internalValue = req.displayVal; } catch (_) {}
            }
            if (typeof tfVm.$emit === 'function') {
              tfVm.$emit('input', req.displayVal);
              tfVm.$emit('change', req.displayVal);
              tfVm.$emit('blur', { target: el });
            }
          } catch (_) {}
        }

        let modelVal = req.isoVal;
        if (dpVm) {
          const existingModel = String(dpVm.value ?? dpVm.$props?.value ?? '').trim();
          const fmtHint = String(dpVm.valueFormat ?? dpVm.outputFormat ?? dpVm.modelFormat ?? '').trim();
          if (/^\d{2}\/\d{2}\/\d{4}$/.test(existingModel) || /^DD\/MM\/YYYY$/i.test(fmtHint)) {
            modelVal = req.displayVal;
          }
          for (const k of ['displayDate', 'formattedDate', 'displayValue', 'inputValue', 'textValue', 'typedDate', 'dateFormatted', 'rawValue', 'maskedValue']) {
            if (k in dpVm) { try { dpVm[k] = req.displayVal; } catch (_) {} }
          }
          for (const k of ['internalDate', 'selectedDate', 'localDate', 'dateValue', 'modelValue', 'innerValue', 'date', 'internalValue']) {
            if (k in dpVm && dpVm[k] !== modelVal) { try { dpVm[k] = modelVal; } catch (_) {} }
          }
          for (const k of ['menu', 'menuOpen', 'isMenuOpen', 'showMenu', 'isActive']) {
            if (k in dpVm) { try { dpVm[k] = false; } catch (_) {} }
          }
          if (typeof dpVm.$emit === 'function') {
            dpVm.$emit('input', modelVal);
            dpVm.$emit('change', modelVal);
            dpVm.$emit('update:value', modelVal);
            dpVm.$emit('blur');
          }
          if (Array.isArray(dpVm.$children)) {
            for (const ch of dpVm.$children) {
              if (ch && 'isActive' in ch) { try { ch.isActive = false; } catch (_) {} }
            }
          }
        }
        syncVueValidationProviders(dpVm || tfVm, modelVal, dpWrap || vi || el);
        writeRes({ ok: true, modelVal });
        return;
      }

      const vm = findVueComponent(el, false);
      if (!isVmInteractive(vm) || typeof vm.$emit !== 'function') {
        writeRes({ ok: false });
        return;
      }
      if (vm.internalValue !== req.value) {
        vm.$emit('input', req.value);
      }
      if (el.classList && el.classList.contains('error--text')) {
        syncVueValidationProviders(vm, req.value, el);
      }
      writeRes({ ok: true });
    } catch (_) {
      writeRes({ ok: false });
    }
  });

  window.addEventListener('fc-ext-vue-catalog', (ev) => {
    const req = parseDetail(ev);
    if (!req || !req.reqId) return;
    const scope = findReqEl(req.reqId) || document;
    try {
      const entries = [];
      scope.querySelectorAll('.v-select').forEach((sel) => {
        const vm = sel && sel.__vue__;
        if (!vm) return;
        const items = Array.isArray(vm.computedItems) && vm.computedItems.length > 0
          ? vm.computedItems
          : (Array.isArray(vm.items) ? vm.items : []);
        if (!items.length || items.length > 80) return;
        const col = sel.closest('.col, [class*="col-"]') || sel.parentElement;
        const lbl = normalizeBn(col?.querySelector?.('label')?.textContent || '').replace(/[\*\s]+/g, ' ').trim();
        if (!lbl || lbl.length < 2) return;
        const options = items.map((it) => normalizeBn(getVmItemText(vm, it))).filter(Boolean);
        if (options.length) entries.push({ label: lbl, options });
      });
      if (scope.setAttribute) scope.setAttribute('data-fc-vue-res', JSON.stringify({ ok: true, entries }));
    } catch (_) {
      if (scope.setAttribute) scope.setAttribute('data-fc-vue-res', JSON.stringify({ ok: false, entries: [] }));
    }
  });
})();
