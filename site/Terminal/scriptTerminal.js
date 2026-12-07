(function () {
  'use strict';

  var MAX_LINE_LENGTH = 80;
  var MAX_OUTPUT_LINES = 1000;
  var MAX_HISTORY = 100;
  var DEFAULT_SECTION = 'console';
  var HAS_SERIAL = 'serial' in navigator;

  var SECTION_TITLES = {
    console: 'Консоль',
    editor: 'Редактор',
    learn: 'Учебные материалы'
  };

  var STATUS_LABELS = {
    disconnected: 'Не подключено',
    connecting: 'Подключение…',
    connected: 'Подключено',
    error: 'Ошибка',
    unsupported: 'Недоступно'
  };

  var state = {
    section: DEFAULT_SECTION,
    status: 'disconnected',
    port: null,
    reader: null,
    closing: false,
    rxLine: null,       // незавершённая строка вывода устройства
    skipLF: false,      // предыдущий фрагмент закончился на CR
    history: [],
    historyIndex: -1,   // -1 = вводимый черновик
    draft: ''
  };

  var els = {
    navLinks: Array.prototype.slice.call(document.querySelectorAll('.nav-link')),
    sections: Array.prototype.slice.call(document.querySelectorAll('.section')),
    connection: document.getElementById('connection'),
    connectionText: document.getElementById('connectionText'),
    connectionDetail: document.getElementById('connectionDetail'),
    connectBtn: document.getElementById('connectBtn'),
    baud: document.getElementById('baudSelect'),
    clearBtn: document.getElementById('clearBtn'),
    terminal: document.getElementById('terminal'),
    output: document.getElementById('output'),
    form: document.getElementById('inputForm'),
    cmd: document.getElementById('cmd')
  };

  var encoder = new TextEncoder();

  function noop() {}

  // ------------------------------------------------------------ terminal
  function isNearBottom() {
    return els.output.scrollHeight - els.output.scrollTop - els.output.clientHeight < 40;
  }

  function scrollToBottom() {
    els.output.scrollTop = els.output.scrollHeight;
  }

  function trimOutput() {
    while (els.output.childElementCount > MAX_OUTPUT_LINES) {
      els.output.firstElementChild.remove();
    }
  }

  function createLine(kind, text) {
    var line = document.createElement('div');
    line.className = 'line ' + kind;
    line.textContent = text;
    els.output.append(line);
    return line;
  }

  function printLine(kind, text) {
    var stick = isNearBottom();
    state.rxLine = null;
    createLine(kind, text);
    trimOutput();
    if (stick) {
      scrollToBottom();
    }
  }

  function printLines(kind, lines) {
    lines.forEach(function (text) {
      printLine(kind, text);
    });
  }

  function clearOutput() {
    els.output.replaceChildren();
    state.rxLine = null;
  }

  // Вывод устройства приходит кусками: дописываем в открытую строку,
  // новая строка создаётся только по переводу строки.
  function appendToOpenLine(text) {
    if (!state.rxLine) {
      state.rxLine = createLine('out', '');
    }
    state.rxLine.textContent += text;
  }

  function closeOpenLine() {
    if (!state.rxLine) {
      createLine('out', '');
    }
    state.rxLine = null;
  }

  function receive(text) {
    var stick = isNearBottom();
    if (state.skipLF && text.charAt(0) === '\n') {
      text = text.slice(1);
    }
    state.skipLF = text.charAt(text.length - 1) === '\r';
    text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    // управляющие символы (кроме \n и \t) в консоль не выводим
    text = text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
    text.split('\n').forEach(function (part, index) {
      if (index > 0) {
        closeOpenLine();
      }
      if (part) {
        appendToOpenLine(part);
      }
    });
    trimOutput();
    if (stick) {
      scrollToBottom();
    }
  }

  // ------------------------------------------------------------ commands
  function pad(text, length) {
    while (text.length < length) {
      text += ' ';
    }
    return text;
  }

  var commands = {
    help: {
      description: 'список команд',
      run: function () {
        var lines = ['Команды консоли:'];
        Object.keys(commands).forEach(function (name) {
          lines.push('  ' + pad('/' + name, 13) + '— ' + commands[name].description);
        });
        lines.push('Остальной текст отправляется на устройство (печатный ASCII, до ' +
          MAX_LINE_LENGTH + ' символов).');
        printLines('sys', lines);
      }
    },
    connect: {
      description: 'подключить устройство',
      run: function () {
        connect();
      }
    },
    disconnect: {
      description: 'отключить устройство',
      run: function () {
        if (state.status === 'connected') {
          disconnect();
        } else {
          printLine('sys', 'Устройство не подключено.');
        }
      }
    },
    status: {
      description: 'состояние подключения',
      run: function () {
        var text = 'Состояние: ' + STATUS_LABELS[state.status];
        if (els.connectionDetail.textContent) {
          text += ' · ' + els.connectionDetail.textContent;
        }
        printLine('sys', text);
      }
    },
    clear: {
      description: 'очистить консоль (Ctrl+L)',
      run: clearOutput
    }
  };

  function runLocal(text) {
    var name = text.slice(1).trim().toLowerCase().split(/\s+/)[0];
    printLine('in', '> ' + text);
    if (Object.prototype.hasOwnProperty.call(commands, name)) {
      commands[name].run();
    } else {
      printLine('err', 'Неизвестная команда: /' + name + '. Список команд: /help');
    }
  }

  function sendCommand(text) {
    printLine('in', '> ' + text);
    if (state.status !== 'connected') {
      printLine('err', 'Устройство не подключено. Нажмите «Подключить» или введите /connect.');
      return;
    }
    if (!/^[\x20-\x7E]*$/.test(text)) {
      printLine('err', 'Допустим только печатный ASCII: латиница, цифры и знаки.');
      return;
    }
    sendRaw(text).catch(function (error) {
      printLine('err', 'Ошибка передачи: ' + error.message);
    });
  }

  function handleInput(raw) {
    var text = raw.replace(/\s+$/, '');
    if (!text) {
      if (state.status === 'connected') {
        sendCommand('');
      }
      return;
    }
    if (state.history[state.history.length - 1] !== text) {
      state.history.push(text);
      if (state.history.length > MAX_HISTORY) {
        state.history.shift();
      }
    }
    if (text.charAt(0) === '/') {
      runLocal(text);
    } else {
      sendCommand(text);
    }
  }

  function historyStep(direction) {
    if (!state.history.length) {
      return;
    }
    if (state.historyIndex === -1) {
      state.draft = els.cmd.value;
    }
    var next = state.historyIndex + direction;
    if (next < -1) {
      next = -1;
    }
    if (next > state.history.length - 1) {
      next = state.history.length - 1;
    }
    state.historyIndex = next;
    els.cmd.value = next === -1
      ? state.draft
      : state.history[state.history.length - 1 - next];
    els.cmd.setSelectionRange(els.cmd.value.length, els.cmd.value.length);
  }

  // ----------------------------------------------------- connection state
  function setStatus(status, detail) {
    state.status = status;
    els.connection.dataset.state = status;
    els.connectionText.textContent = STATUS_LABELS[status];
    els.connectionDetail.textContent = detail || '';
    els.connection.title = detail || '';
    els.connectBtn.textContent = status === 'connected' ? 'Отключить' : 'Подключить';
    els.connectBtn.disabled = status === 'connecting' || status === 'unsupported';
    els.baud.disabled = status === 'connecting' || status === 'connected';
  }

  // -------------------------------------------------------------- device
  function connect() {
    if (!HAS_SERIAL) {
      printLine('err', 'Web Serial API недоступен. Нужен Chrome или Edge и адрес https:// или http://localhost.');
      return;
    }
    if (state.status === 'connecting' || state.status === 'connected') {
      return;
    }
    var baudRate = parseInt(els.baud.value, 10) || 9600;
    setStatus('connecting');
    navigator.serial.requestPort().then(function (port) {
      return port.open({ baudRate: baudRate }).then(function () {
        return port;
      });
    }).then(function (port) {
      state.port = port;
      state.closing = false;
      state.rxLine = null;
      state.skipLF = false;
      state.reader = port.readable.getReader();
      setStatus('connected', baudRate + ' бод');
      printLine('sys', 'Устройство подключено (' + baudRate + ' бод).');
      pump(state.reader, new TextDecoder());
    }).catch(function (error) {
      if (error && error.name === 'NotFoundError') {
        setStatus('disconnected');
        printLine('sys', 'Подключение отменено: устройство не выбрано.');
      } else {
        setStatus('error', error.message);
        printLine('err', 'Не удалось подключиться: ' + error.message);
      }
    });
  }

  function disconnect() {
    if (!state.port || !state.reader) {
      return;
    }
    state.closing = true;
    // после cancel() чтение завершится и pump вызовет onDeviceClosed
    state.reader.cancel().catch(noop);
  }

  function pump(reader, decoder) {
    reader.read().then(function (result) {
      if (result.done) {
        onDeviceClosed(reader);
        return;
      }
      if (result.value) {
        receive(decoder.decode(result.value, { stream: true }));
      }
      pump(reader, decoder);
    }).catch(function (error) {
      onDeviceClosed(reader, error);
    });
  }

  function closePort() {
    var port = state.port;
    var reader = state.reader;
    state.port = null;
    state.reader = null;
    state.closing = false;
    if (!port) {
      return Promise.resolve();
    }
    try {
      reader.releaseLock();
    } catch (e) {
      noop();
    }
    return port.close().catch(noop);
  }

  function onDeviceClosed(reader, error) {
    if (state.reader !== reader) {
      return; // уже обработано
    }
    var requested = state.closing;
    closePort().then(function () {
      if (requested) {
        setStatus('disconnected');
        printLine('sys', 'Устройство отключено.');
      } else {
        setStatus('error', 'Соединение потеряно');
        printLine('err', 'Соединение с устройством потеряно' +
          (error && error.message ? ': ' + error.message : '') + '.');
      }
    });
  }

  function sendRaw(text) {
    var port = state.port;
    if (!port || !port.writable) {
      return Promise.reject(new Error('Устройство не подключено'));
    }
    var writer = port.writable.getWriter();
    return writer.write(encoder.encode(text + '\r\n')).then(function () {
      writer.releaseLock();
    }, function (error) {
      writer.releaseLock();
      throw error;
    });
  }

  // ---------------------------------------------------------- navigation
  function sectionFromHash() {
    var id = location.hash.replace(/^#/, '');
    return Object.prototype.hasOwnProperty.call(SECTION_TITLES, id) ? id : DEFAULT_SECTION;
  }

  function showSection(id, focus) {
    state.section = id;
    els.sections.forEach(function (section) {
      section.hidden = section.dataset.section !== id;
    });
    els.navLinks.forEach(function (link) {
      var active = link.dataset.section === id;
      link.classList.toggle('active', active);
      if (active) {
        link.setAttribute('aria-current', 'page');
      } else {
        link.removeAttribute('aria-current');
      }
    });
    document.title = 'МРМЗ-2 · ' + SECTION_TITLES[id];
    if (id === 'console') {
      scrollToBottom();
      if (focus) {
        els.cmd.focus();
      }
    }
  }

  // --------------------------------------------------------------- wiring
  els.form.addEventListener('submit', function (event) {
    event.preventDefault();
    var value = els.cmd.value;
    els.cmd.value = '';
    state.historyIndex = -1;
    state.draft = '';
    handleInput(value);
  });

  els.cmd.addEventListener('keydown', function (event) {
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      historyStep(1);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      historyStep(-1);
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l') {
      event.preventDefault();
      clearOutput();
    }
  });

  els.terminal.addEventListener('click', function () {
    if (String(window.getSelection()) === '') {
      els.cmd.focus();
    }
  });

  els.clearBtn.addEventListener('click', function () {
    clearOutput();
    els.cmd.focus();
  });

  els.connectBtn.addEventListener('click', function () {
    if (state.status === 'connected') {
      disconnect();
    } else {
      connect();
    }
  });

  window.addEventListener('hashchange', function () {
    showSection(sectionFromHash(), true);
  });

  if (HAS_SERIAL) {
    navigator.serial.addEventListener('disconnect', function (event) {
      if (state.port && event.target === state.port) {
        onDeviceClosed(state.reader, new Error('устройство отключено от порта'));
      }
    });
  }

  // ---------------------------------------------------------------- init
  els.cmd.maxLength = MAX_LINE_LENGTH;
  showSection(sectionFromHash(), false);
  printLine('sys', 'МРМЗ-2 · консоль готова. Введите /help, чтобы увидеть список команд.');
  if (HAS_SERIAL) {
    setStatus('disconnected');
    printLine('sys', 'Нажмите «Подключить» или введите /connect.');
  } else {
    setStatus('unsupported');
    printLine('err', 'Браузер не поддерживает Web Serial API. Откройте страницу в Chrome или Edge по https:// или http://localhost.');
  }
}());