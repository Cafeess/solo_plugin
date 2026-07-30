(() => {
  "use strict";

  const COMMAND_EVENT = "typingbox-qa:command";
  const STATUS_EVENT = "typingbox-qa:status";
  const TARGET_PATH = "/study/rus";

  const state = {
    adapters: [],
    typingbox: null,
    originalRun: null,
    lastRunOptions: null,
    currentJob: null,
    pendingConfig: null,
    running: false,
    stopRequested: false,
    qaSession: false,
    runId: 0,
    progress: 0,
    errorsDone: 0,
    errorsPlanned: 0,
    currentSpeed: 0,
    completionFallback: null
  };

  function emitStatus(patch = {}) {
    const payload = {
      ok: patch.ok !== false,
      phase: patch.phase || "ready",
      message: patch.message || "Готово",
      running: state.running,
      progress: Number.isFinite(patch.progress) ? patch.progress : state.progress,
      errorsDone: Number.isFinite(patch.errorsDone) ? patch.errorsDone : state.errorsDone,
      errorsPlanned: Number.isFinite(patch.errorsPlanned)
        ? patch.errorsPlanned
        : state.errorsPlanned,
      currentSpeed: Number.isFinite(patch.currentSpeed)
        ? patch.currentSpeed
        : state.currentSpeed,
      testDetected: Boolean(state.lastRunOptions),
      jobLoaded: Boolean(state.currentJob),
      qaSession: state.qaSession
    };

    document.dispatchEvent(new CustomEvent(STATUS_EVENT, { detail: payload }));
  }

  function fail(message) {
    state.running = false;
    state.pendingConfig = null;
    emitStatus({ ok: false, phase: "error", message });
  }

  function copyRunOptions(options) {
    return {
      course: options && options.course ? options.course : null,
      actions: {
        load: options && options.actions ? options.actions.load : null,
        save: options && options.actions ? options.actions.save : null,
        quit: options && options.actions ? options.actions.quit : null,
        loop: options && options.actions ? options.actions.loop : null
      }
    };
  }

  function localQuitResponse() {
    state.running = false;
    state.stopRequested = true;
    emitStatus({
      phase: "stopped",
      message: "QA-сеанс остановлен. Незавершённый результат не сохранялся."
    });

    return {
      success: true,
      data: {}
    };
  }

  function wrapTypingbox(box) {
    if (!box || typeof box !== "object" || box.__typingboxQaWrapped) {
      return box;
    }

    if (typeof box.run !== "function" || typeof box.hook !== "function") {
      return box;
    }

    Object.defineProperty(box, "__typingboxQaWrapped", {
      value: true,
      configurable: false,
      enumerable: false,
      writable: false
    });

    state.typingbox = box;
    state.originalRun = box.run;

    box.run = function wrappedRun(options) {
      state.lastRunOptions = copyRunOptions(options || {});
      state.currentJob = null;
      state.qaSession = false;

      emitStatus({
        phase: "test-detected",
        message: "Тест открыт. Задайте параметры в расширении и нажмите «Старт»."
      });

      return state.originalRun.call(this, options);
    };

    box.hook({
      "load.job": function onLoadJob(job) {
        state.currentJob = job || null;

        emitStatus({
          phase: state.pendingConfig ? "qa-loaded" : "test-ready",
          message: state.pendingConfig
            ? "QA-задание загружено. Запускается ввод…"
            : "Тест загружен и готов к запуску QA."
        });

        if (state.pendingConfig) {
          const config = state.pendingConfig;
          state.pendingConfig = null;
          window.setTimeout(() => startAutomation(config), 180);
        }
      },
      "saving.job": function onSavingJob() {
        if (!state.qaSession) {
          return;
        }

        clearTimeout(state.completionFallback);
        emitStatus({
          phase: "saving",
          message: "Текст введён. Результат сохраняется в системе…",
          progress: 100,
          errorsDone: state.errorsDone,
          errorsPlanned: state.errorsPlanned
        });
      },
      "save.job": function onSaveJob(_job, _payload, result) {
        if (!state.qaSession) {
          return;
        }

        clearTimeout(state.completionFallback);
        state.running = false;
        state.stopRequested = false;
        state.progress = 100;
        state.qaSession = false;

        const passed = Boolean(result && result.passed);
        emitStatus({
          phase: "completed",
          message: passed
            ? "QA-тест завершён, результат сохранён в системе."
            : "QA-тест завершён и сохранён, но система не засчитала результат.",
          progress: 100,
          errorsDone: state.errorsDone,
          errorsPlanned: state.errorsPlanned
        });
      },
      closebox: function onCloseBox() {
        stopAutomation("Окно теста закрыто.");
      }
    });

    emitStatus({
      phase: "ready",
      message: "Расширение готово. Откройте тест скорости вручную."
    });

    return box;
  }

  function wrapErgotyping(ergo) {
    if (!ergo || typeof ergo !== "object" || ergo.__typingboxQaWrapped) {
      return ergo;
    }

    if (typeof ergo.TypingAdapter !== "function") {
      return ergo;
    }

    const OriginalAdapter = ergo.TypingAdapter;

    function CapturedTypingAdapter(...args) {
      const instance = new OriginalAdapter(...args);
      state.adapters.push(instance);
      return instance;
    }

    CapturedTypingAdapter.prototype = OriginalAdapter.prototype;
    Object.setPrototypeOf(CapturedTypingAdapter, OriginalAdapter);

    ergo.TypingAdapter = CapturedTypingAdapter;

    Object.defineProperty(ergo, "__typingboxQaWrapped", {
      value: true,
      configurable: false,
      enumerable: false,
      writable: false
    });

    return ergo;
  }

  function installWindowTrap(propertyName, wrapper) {
    const descriptor = Object.getOwnPropertyDescriptor(window, propertyName);

    if (descriptor && descriptor.configurable === false) {
      if (window[propertyName]) {
        wrapper(window[propertyName]);
      }
      return;
    }

    let value = window[propertyName];
    if (value) {
      value = wrapper(value);
    }

    Object.defineProperty(window, propertyName, {
      configurable: true,
      enumerable: true,
      get() {
        return value;
      },
      set(nextValue) {
        value = wrapper(nextValue);
      }
    });
  }

  function validateConfig(config) {
    const minSpeed = Number(config && config.minSpeed);
    const maxSpeed = Number(config && config.maxSpeed);
    const errors = Number(config && config.errors);

    if (!Number.isInteger(minSpeed) || !Number.isInteger(maxSpeed)) {
      return { ok: false, message: "Диапазон скорости задан неверно." };
    }

    if (minSpeed < 40 || maxSpeed > 700 || minSpeed >= maxSpeed) {
      return { ok: false, message: "Допустимый диапазон: от 40 до 700 зн/мин." };
    }

    if (minSpeed % 10 !== 0 || maxSpeed % 10 !== 0 || maxSpeed - minSpeed !== 10) {
      return {
        ok: false,
        message: "Выберите диапазон шириной 10 зн/мин, например 200–210."
      };
    }

    if (!Number.isInteger(errors) || errors < 0 || errors > 999) {
      return { ok: false, message: "Количество ошибок должно быть от 0 до 999." };
    }

    return {
      ok: true,
      config: { minSpeed, maxSpeed, errors }
    };
  }

  function beginQaSession(config) {
    const validation = validateConfig(config);
    if (!validation.ok) {
      fail(validation.message);
      return;
    }

    if (location.pathname !== TARGET_PATH && !location.pathname.startsWith(`${TARGET_PATH}/`)) {
      fail("Откройте страницу русского курса.");
      return;
    }

    if (!state.typingbox || !state.originalRun) {
      fail("Модуль TypingBox ещё не загружен. Обновите страницу.");
      return;
    }

    if (!state.lastRunOptions || !state.lastRunOptions.actions.load) {
      fail("Сначала вручную откройте «Тест скорости» на странице.");
      return;
    }

    stopAutomation(null, true);

    state.qaSession = true;
    state.pendingConfig = validation.config;
    state.currentJob = null;
    state.progress = 0;
    state.errorsDone = 0;
    state.errorsPlanned = validation.config.errors;
    state.currentSpeed = 0;
    state.stopRequested = false;

    if (!state.lastRunOptions.actions.save) {
      fail("У теста отсутствует штатный адрес сохранения результата.");
      return;
    }

    const qaOptions = {
      course: state.lastRunOptions.course,
      actions: {
        load: state.lastRunOptions.actions.load,
        save: state.lastRunOptions.actions.save,
        quit: localQuitResponse,
        loop: null
      }
    };

    emitStatus({
      phase: "reloading",
      message: "Перезапуск теста в локальном QA-режиме…"
    });

    state.originalRun.call(state.typingbox, qaOptions);
  }

  function activeAdapter() {
    for (let index = state.adapters.length - 1; index >= 0; index -= 1) {
      const adapter = state.adapters[index];
      if (!adapter || typeof adapter.emulateKey !== "function") {
        continue;
      }
      if (typeof adapter.isUnlocked !== "function" || adapter.isUnlocked()) {
        return adapter;
      }
    }
    return null;
  }

  function decodedJobText(job) {
    if (!job || !job.text || typeof job.text.real !== "string") {
      return "";
    }

    const decoder = window.ergotyping && window.ergotyping.replaceHTMLSymbolsToChars;
    let text = typeof decoder === "function" ? decoder(job.text.real) : job.text.real;

    if (!text.endsWith("\n")) {
      text += "\n";
    }

    return text;
  }

  function errorPositions(text, count) {
    const eligible = [];

    for (let index = 3; index < text.length - 2; index += 1) {
      if (!/\s/u.test(text[index])) {
        eligible.push(index);
      }
    }

    if (count > eligible.length) {
      return null;
    }

    for (let index = eligible.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(Math.random() * (index + 1));
      [eligible[index], eligible[swapIndex]] = [eligible[swapIndex], eligible[index]];
    }

    const selected = [];
    for (const position of eligible) {
      if (selected.every((existing) => Math.abs(existing - position) > 1)) {
        selected.push(position);
        if (selected.length === count) {
          break;
        }
      }
    }

    return selected.length === count ? new Set(selected) : null;
  }

  function randomInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  function wrongCharacter(expected) {
    const pools = [
      "фывапролджэячсмитьбюёцукенгшщзхъ",
      "ФЫВАПРОЛДЖЭЯЧСМИТЬБЮЁЦУКЕНГШЩЗХЪ",
      "abcdefghijklmnopqrstuvwxyz",
      "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
      "0123456789",
      ".,;:!?-—()[]{}\"'"
    ];

    let pool = pools.find((candidate) => candidate.includes(expected));
    if (!pool) {
      pool = "фывапролджэячсмитьбюёцукенгшщзхъabcdefghijklmnopqrstuvwxyz0123456789";
    }

    const candidates = Array.from(new Set(pool.split(""))).filter((character) => character !== expected);
    return candidates[randomInt(0, candidates.length - 1)] || "а";
  }

  function keyArgument(character) {
    if (character === "\n") {
      return window.ergotyping && window.ergotyping.KEY_ENTER
        ? window.ergotyping.KEY_ENTER
        : 13;
    }
    return character;
  }

  function sleep(milliseconds) {
    return new Promise((resolve) => window.setTimeout(resolve, Math.max(0, milliseconds)));
  }

  async function waitUntil(deadline, runId) {
    while (!state.stopRequested && state.runId === runId) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        return true;
      }
      await sleep(Math.min(remaining, 50));
    }
    return false;
  }

  async function startAutomation(config) {
    if (!state.currentJob) {
      fail("Задание не было загружено.");
      return;
    }

    if (
      state.typingbox &&
      Number.isFinite(state.typingbox.TYPE_TEST) &&
      state.currentJob.type !== state.typingbox.TYPE_TEST
    ) {
      fail("Открыт не тест скорости. Закройте его и выберите «Тест скорости». ");
      return;
    }

    const adapter = activeAdapter();
    if (!adapter) {
      fail("Не удалось получить активный адаптер клавиатуры TypingBox.");
      return;
    }

    const text = decodedJobText(state.currentJob);
    if (!text) {
      fail("В загруженном задании отсутствует текст.");
      return;
    }

    const plannedErrors = errorPositions(text, config.errors);
    if (!plannedErrors) {
      fail("Для этого текста указано слишком много ошибок. Уменьшите значение.");
      return;
    }

    state.runId += 1;
    const runId = state.runId;
    state.running = true;
    state.stopRequested = false;
    state.progress = 0;
    state.errorsDone = 0;
    state.errorsPlanned = config.errors;

    emitStatus({
      phase: "running",
      message: "QA-ввод выполняется…",
      progress: 0,
      errorsDone: 0,
      errorsPlanned: config.errors
    });

    let deadline = performance.now() + 300;

    for (let index = 0; index < text.length; index += 1) {
      if (state.stopRequested || state.runId !== runId) {
        break;
      }

      const currentSpeed = randomInt(config.minSpeed, config.maxSpeed);
      const interval = 60000 / currentSpeed;
      state.currentSpeed = currentSpeed;

      const mayContinue = await waitUntil(deadline, runId);
      if (!mayContinue) {
        break;
      }

      const expected = text[index];

      if (plannedErrors.has(index)) {
        adapter.emulateKey(keyArgument(wrongCharacter(expected)), false);
        await sleep(Math.min(75, Math.max(35, interval * 0.2)));

        if (state.stopRequested || state.runId !== runId) {
          break;
        }

        adapter.emulateKey(
          window.ergotyping && window.ergotyping.KEY_BACKSPACE
            ? window.ergotyping.KEY_BACKSPACE
            : 8,
          false
        );
        await sleep(Math.min(75, Math.max(35, interval * 0.2)));

        if (state.stopRequested || state.runId !== runId) {
          break;
        }

        adapter.emulateKey(keyArgument(expected), false);
        state.errorsDone += 1;
      } else {
        adapter.emulateKey(keyArgument(expected), false);
      }

      state.progress = Math.min(100, Math.round(((index + 1) / text.length) * 100));
      deadline += interval;

      if (index % 4 === 0 || index === text.length - 1) {
        emitStatus({
          phase: "running",
          message: "QA-ввод выполняется…",
          progress: state.progress,
          currentSpeed,
          errorsDone: state.errorsDone,
          errorsPlanned: state.errorsPlanned
        });
      }
    }

    if (state.stopRequested || state.runId !== runId) {
      state.running = false;
      emitStatus({
        phase: "stopped",
        message: "Ввод остановлен пользователем. Данные не отправлены.",
        progress: state.progress
      });
      return;
    }

    state.running = false;
    state.progress = 100;

    emitStatus({
      phase: "finishing",
      message: "Текст введён. TypingBox формирует и сохраняет результат…",
      progress: 100,
      errorsDone: state.errorsDone,
      errorsPlanned: state.errorsPlanned
    });

    clearTimeout(state.completionFallback);
    state.completionFallback = window.setTimeout(() => {
      emitStatus({
        phase: "saving",
        message: "Ввод завершён. Ожидание ответа сервера о сохранении…",
        progress: 100,
        errorsDone: state.errorsDone,
        errorsPlanned: state.errorsPlanned
      });
    }, 3500);
  }

  function stopAutomation(message = "Ввод остановлен пользователем.", silent = false) {
    state.stopRequested = true;
    state.runId += 1;
    state.running = false;
    state.pendingConfig = null;
    clearTimeout(state.completionFallback);

    if (!silent && message) {
      emitStatus({
        phase: "stopped",
        message,
        progress: state.progress
      });
    }
  }

  document.addEventListener(COMMAND_EVENT, (event) => {
    const detail = event.detail || {};

    switch (detail.command) {
      case "start":
        beginQaSession(detail.config || {});
        break;
      case "stop":
        stopAutomation();
        break;
      case "get-status":
        emitStatus();
        break;
      default:
        fail("Неизвестная команда расширения.");
    }
  });

  installWindowTrap("ergotyping", wrapErgotyping);
  installWindowTrap("typingbox", wrapTypingbox);

  emitStatus({
    phase: "initializing",
    message: "Ожидание загрузки TypingBox…"
  });
})();
