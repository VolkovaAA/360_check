const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path').join(__dirname, '..', 'index.html');

function model() {
  assert.ok(fs.existsSync(path), 'Файл прототипа должен существовать');
  const script = fs.readFileSync(path, 'utf8').match(/<script id="model">([\s\S]*?)<\/script>/);
  assert.ok(script, 'В HTML должна быть модель анкет');
  return vm.runInNewContext(script[1] + '\nmodel');
}

test('дизайнер видит самооценку и всех коллег', () => {
  const app = model();
  assert.equal(app.people.length, 14);
  assert.equal(app.people.filter(person => person.role === 'Продуктовый дизайнер').length, 10);
  assert.equal(app.targets(6).join(','), '1,2,3,4,5,6,7,8,9,10,11');
});

test('тестовые оценивающие видят всех одиннадцать человек, включая UX-редактора', () => {
  const app = model();
  assert.equal(app.person(11).role, 'UX-редактор');
  assert.equal(app.people.slice(11).map(person => person.name + ' · ' + person.role).join(', '),
    'Катя · Продакт, Оля · Системный аналитик, Вова · Разработчик');
  for (const id of [12, 13, 14]) assert.equal(app.targets(id).join(','), '1,2,3,4,5,6,7,8,9,10,11');
  const state = app.createState();
  assert.equal(app.save(state, 12, 11, { score: 5 }, 'sent'), true);
  assert.equal(app.save(state, 12, 13, { score: 5 }, 'sent'), false);
});

test('UX-редактор может оценить всех дизайнеров и заполнить самооценку', () => {
  const app = model();
  const state = app.createState();
  assert.equal(app.targets(11).join(','), '1,2,3,4,5,6,7,8,9,10,11');
  assert.equal(app.save(state, 11, 11, { score: 5 }, 'sent'), true);
  assert.equal(app.responses(state, 11).find(response => response.from === 11).score, 5);
});

test('черновик доступен до отправки, результаты включают только отправленные анкеты', () => {
  const app = model();
  const state = app.createState();
  assert.equal(app.save(state, 1, 1, { score: 4, comment: 'Черновик' }, 'draft'), true);
  assert.equal(app.responses(state, 1).some(response => response.from === 1), false);
  assert.equal(app.save(state, 1, 1, { score: 0 }, 'sent'), false);
  assert.equal(app.save(state, 1, 1, { score: 5, comment: 'Ответ' }, 'sent'), true);
  assert.equal(app.save(state, 1, 1, { score: 1 }, 'sent'), false);
  assert.equal(app.responses(state, 1).find(response => response.from === 1).score, 5);
});

test('вход в роли дизайнера или UX-редактора принимает только имя из списка этой роли', () => {
  const app = model();
  const state = app.createState();
  assert.equal(app.identify(state, 'Продуктовый дизайнер', '1')?.id, 1);
  assert.equal(app.identify(state, 'UX-редактор', '11')?.id, 11);
  assert.equal(app.identify(state, 'UX-редактор', '1'), undefined);
});

test('гость входит со своим именем и остаётся автором ответов при повторном входе', () => {
  const app = model();
  const state = app.createState();
  assert.equal(app.identify(state, 'Разработчик', '   '), undefined);
  assert.equal(app.identify(state, 'Администратор', 'Гость'), undefined);
  assert.equal(app.identify(state, 'Продакт', 'Катя').id, 12);
  const guest = app.identify(state, 'Системный аналитик', '  Анна  Иванова ');
  assert.equal(guest.name, 'Анна Иванова');
  assert.equal(app.targets(guest.id, state).length, 11);
  assert.equal(app.targets(guest.id, state).includes(guest.id), false);
  assert.equal(app.save(state, guest.id, 11, { score: 5 }, 'sent'), true);
  assert.equal(app.responses(state, 11).find(response => response.from === guest.id).score, 5);
  const restored = JSON.parse(JSON.stringify(state));
  assert.equal(app.identify(restored, 'Системный аналитик', 'анна иванова').id, guest.id);
  assert.equal(app.participants(restored).length, 15);
});

function prototype(viewer, storage = new Map()) {
  const [, modelScript, uiScript] = fs.readFileSync(path, 'utf8')
    .match(/<script id="model">([\s\S]*?)<\/script>\s*<script>([\s\S]*?)<\/script>/);
  const handlers = {};
  const fields = {};
  function field(selector) {
    const listeners = {};
    return fields[selector] ??= {
      value: '',
      children: [],
      attributes: {},
      focus() {},
      setAttribute(name, value) { this.attributes[name] = value; },
      removeAttribute(name) { delete this.attributes[name]; },
      addEventListener(event, handler) { listeners[event] = handler; },
      dispatch(event, details = {}) {
        listeners[event]?.({ target: this, preventDefault() {}, ...details });
      }
    };
  }
  const screen = {
    parentElement: { classList: { toggle() {} } },
    addEventListener: (event, handler) => { handlers[event] = handler; },
    insertAdjacentHTML(_, html) { this.innerHTML = html + this.innerHTML; },
    querySelector: selector => selector.startsWith('#') ? field(selector) : null
  };
  const clickHandlers = {};
  const elements = { '#screen': screen };
  const context = vm.createContext({
    document: {
      querySelector: selector => elements[selector] ??= {},
      addEventListener: (event, handler) => { clickHandlers[event] = handler; }
    },
    FormData: class {
      constructor(form) { this.fields = form.fields; }
      get(name) { return this.fields[name] ?? null; }
    },
    localStorage: {
      getItem: key => storage.get(key) ?? (key.endsWith('-participant') && viewer !== null ? String(viewer) : null),
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)
    },
    window: { scrollTo() {} }
  });
  vm.runInContext(modelScript + '\n' + uiScript, context);
  return {
    screen,
    fields,
    run: code => vm.runInContext(code, context),
    change: target => handlers.change({ target }),
    input: target => handlers.input({ target }),
    click: (action, id, form) => clickHandlers.click({ target: { closest: () => ({ dataset: { action, id }, form }) } }),
    submit: form => clickHandlers.submit({ target: form, preventDefault() {} })
  };
}

test('после перезапуска сохраняются кабинет, отправленная анкета и автосохранённый черновик Насти', () => {
  const storage = new Map();
  const first = prototype(null, storage);
  first.submit({ id: 'entry-form', fields: { role: 'Продакт', identity: 'Настя' } });
  first.click('open-review', '1');
  first.submit({ id: 'review-form', fields: { score: '4', comment: '', improvement: '' } });
  first.click('navigate', 'reviews');
  first.click('open-review', '2');
  const form = { id: 'review-form', fields: { score: '', comment: 'Обсуждает решения с командой', improvement: '' } };
  first.input({ form, name: 'comment' });

  const restarted = prototype(null, storage);
  assert.match(restarted.screen.innerHTML, /class="count">1 из 11/);
  assert.match(restarted.screen.innerHTML, /Черновик/);
  restarted.click('open-review', '2');
  assert.match(restarted.screen.innerHTML, /Обсуждает решения с командой/);
});

test('комбобокс подсказывает имена по роли и открывает существующий кабинет', () => {
  const storage = new Map();
  const first = prototype(null, storage);
  first.submit({ id: 'entry-form', fields: { role: 'Продакт', identity: 'Настя' } });
  first.click('open-review', '1');
  first.submit({ id: 'review-form', fields: { score: '4', comment: '', improvement: '' } });
  first.click('sign-out', '');

  const returning = prototype(null, storage);
  assert.match(returning.screen.innerHTML, /id="entry-form"/);
  returning.change({ id: 'entry-role', value: 'Продакт' });
  const field = returning.fields['#entry-name-field'].innerHTML;
  assert.match(field, /<input[^>]*name="identity"[^>]*role="combobox"/);
  assert.match(field, /id="entry-name-options"[^>]*role="listbox"/);
  assert.doesNotMatch(field, /<select|<datalist/);
  const input = returning.fields['#entry-name'];
  const list = returning.fields['#entry-name-options'];
  input.value = 'на';
  input.dispatch('input');
  assert.match(list.innerHTML, /role="option"[^>]*>Настя<\/li>/);
  assert.doesNotMatch(list.innerHTML, /Катя|Вова|Оля/);
  input.dispatch('keydown', { key: 'ArrowDown' });
  assert.equal(input.attributes['aria-activedescendant'], 'entry-name-option-0');
  input.dispatch('keydown', { key: 'Enter' });
  assert.equal(input.value, 'Настя');
  assert.equal(list.hidden, true);
  input.value = 'на';
  input.dispatch('input');
  list.dispatch('click', { target: { closest: () => ({ dataset: { index: '0' } }) } });
  assert.equal(input.value, 'Настя');
  assert.equal(list.hidden, true);
  input.dispatch('click');
  input.dispatch('keydown', { key: 'Escape' });
  assert.equal(input.attributes['aria-expanded'], 'false');
  returning.submit({ id: 'entry-form', fields: { role: 'Продакт', identity: input.value } });
  assert.match(returning.screen.innerHTML, /class="count">1 из 11/);
  assert.equal(returning.run('state.guests.length'), 1);
});

test('экран входа показывает открытую дверь и позволяет выбрать роль', () => {
  const app = prototype(null);
  assert.match(app.screen.innerHTML, /<select id="entry-role" name="role" required>/);
  assert.ok(/<img[^>]+src="data:image\/png;base64,[A-Za-z0-9+/=]+"[^>]*><form\b/.test(app.screen.innerHTML),
    'Встроенная иллюстрация должна располагаться над формой входа');
  app.submit({ id: 'entry-form', fields: { role: 'Продуктовый дизайнер', identity: '1' } });
  assert.match(app.screen.innerHTML, /<h2>Оценка коллег<\/h2>/);
});

test('счётчик коллег учитывает только отправленные анкеты коллег', () => {
  const app = prototype(1);
  assert.match(app.screen.innerHTML, /class="count"[^>]*>1 из 10</);
  app.run("model.save(state, 1, 1, { score: 5 }, 'sent'); render()");
  assert.match(app.screen.innerHTML, /class="count"[^>]*>1 из 10</);
  app.run("model.save(state, 1, 3, { score: 4 }, 'sent'); render()");
  assert.match(app.screen.innerHTML, /class="count"[^>]*>2 из 10</);
  assert.match(prototype(12).screen.innerHTML, /class="count"[^>]*>1 из 11</);
});

test('вихрь расположен в шапке сайта и рядом с именем внутри анкеты', () => {
  const app = prototype(1);
  assert.doesNotMatch(app.screen.innerHTML, /class="screen-illustration review-illustration"/);
  assert.match(fs.readFileSync(path, 'utf8'), /<header id="site-header"[^>]*>\s*<div class="header-inner">\s*<img id="site-mark"/);
  const image = app.run("document.querySelector('#site-mark').src");
  assert.ok(image?.startsWith('data:image/png;base64,'));
  const illustration = '<img class="screen-illustration review-illustration" src="' + image + '"';
  for (const [id, name] of [['1', 'Лена Трошагина'], ['3', 'Катарина Кот']]) {
    app.click('open-review', id);
    const formHeading = app.screen.innerHTML.match(/<form[^>]*id="review-form"[^>]*><div class="review-form-heading">([\s\S]*?)<fieldset>/)?.[1];
    assert.ok(formHeading?.includes(name + '</'));
    assert.ok(formHeading.indexOf(illustration) > formHeading.indexOf(name));
    assert.equal(app.screen.innerHTML.split(illustration).length, 2);
  }
});

test('баннер входящих оценок показывает только людей, отправивших оценку участнику', () => {
  const app = prototype(1);
  const banner = () => app.screen.innerHTML.match(/<section class="panel received-progress">[\s\S]*?<\/section>/)?.[0] ?? '';
  assert.match(banner(), /Тебя уже оценили 4 человека/);
  for (const name of ['Саша Давыдова', 'Катя', 'Оля', 'Вова']) assert.ok(banner().includes(name));
  app.run("model.save(state, 1, 1, { score: 5 }, 'sent'); model.save(state, 3, 1, { score: 4 }, 'draft'); render()");
  assert.match(banner(), /Тебя уже оценили 4 человека/);
  assert.doesNotMatch(banner(), /Лена Трошагина|Катарина Кот/);
  app.run("model.save(state, 3, 1, { score: 4 }, 'sent'); render()");
  assert.match(banner(), /Тебя уже оценили 5 человек/);
  assert.match(banner(), /Катарина Кот/);
  assert.match(prototype(2).screen.innerHTML, /Тебя уже оценил 1 человек/);
  const unrated = prototype(4);
  assert.doesNotMatch(unrated.screen.innerHTML, /class="panel received-progress"/);
  unrated.run("model.save(state, 1, 4, { score: 4 }, 'sent'); render()");
  assert.match(unrated.screen.innerHTML, /Тебя уже оценил 1 человек/);
  assert.doesNotMatch(prototype(12).screen.innerHTML, /class="panel received-progress"/);
});

test('меню разделов доступно только в админке', () => {
  const app = prototype(1);
  assert.equal(app.run('sidebar.hidden'), true);
  assert.equal(app.run('navigation.innerHTML ?? ""'), '');
  app.click('preview-admin', '');
  assert.equal(app.run('sidebar.hidden'), false);
  assert.match(app.run('navigation.innerHTML'), /Ход оценки.*Результаты/);
  app.click('navigate', 'results');
  assert.match(app.screen.innerHTML, /<h1 tabindex="-1">Результаты<\/h1>/);
});

test('самооценка и анкета коллеги показывают три вопроса', () => {
  const app = prototype(1);
  for (const id of ['1', '3']) {
    app.click('open-review', id);
    assert.equal((app.screen.innerHTML.match(/<legend>|<label class="field-label"/g) ?? []).length, 3);
  }
});

test('баннер самооценки позволяет начать и продолжить, а после отправки показывает статус', () => {
  const app = prototype(1);
  const banner = () => app.screen.innerHTML.match(/<section class="panel self-review-banner">[\s\S]*?<\/section>/)?.[0] ?? '';
  const action = () => banner().match(/<button[^>]*data-action="([^"]+)" data-id="([^"]*)">([^<]+)<\/button>/);
  assert.doesNotMatch(banner(), /class="row"/);
  const start = action();
  assert.equal(start?.[3], 'Начать');
  app.click(start[1], start[2]);
  assert.match(app.screen.innerHTML, /id="review-form"/);
  const form = { id: 'review-form', fields: { score: '4', comment: '', improvement: '' } };
  app.click('save-draft', '', form);
  const resume = action();
  assert.equal(resume?.[3], 'Продолжить');
  app.click(resume[1], resume[2]);
  app.submit(form);
  app.click('navigate', 'reviews');
  assert.match(banner(), /Отправлена/);
  assert.equal(action(), null);
});

test('кнопка «Назад» возвращает из анкеты к списку оценок', () => {
  const app = prototype(1);
  app.click('open-review', '3');
  const back = app.screen.innerHTML.match(/<button[^>]*data-action="([^"]+)" data-id="([^"]*)">Назад<\/button>/);
  assert.ok(back, 'Внутри анкеты должна быть кнопка «Назад»');
  app.click(back[1], back[2]);
  assert.match(app.screen.innerHTML, /<h2>Оценка коллег<\/h2>/);
  assert.doesNotMatch(app.screen.innerHTML, /id="review-form"/);
});

test('третий ответ сохраняется в черновике и попадает в отправленную анкету', () => {
  const app = prototype(1);
  const form = {
    id: 'review-form',
    fields: { score: '4', comment: 'Сильная сторона', improvement: 'Обсуждать решения раньше' }
  };
  app.click('open-review', '3');
  app.click('save-draft', '', form);
  assert.equal(app.run('model.review(state, 1, 3).status'), 'draft');
  app.click('open-review', '3');
  assert.match(app.screen.innerHTML, /name="improvement"[^>]*>Обсуждать решения раньше<\/textarea>/);
  app.submit(form);
  assert.match(app.screen.innerHTML, /Анкета отправлена/);
  assert.ok(/<img[^>]+src="data:image\/png;base64,[A-Za-z0-9+/=]+"/.test(app.screen.innerHTML),
    'Экран отправки показывает встроенную иллюстрацию');
  assert.equal(app.run('model.responses(state, 3).find(response => response.from === 1).improvement'), form.fields.improvement);
  const back = app.screen.innerHTML.match(/<button[^>]*data-action="([^"]+)" data-id="([^"]*)">К моим оценкам<\/button>/);
  assert.ok(back, 'На экране отправки должна быть кнопка возврата к оценкам');
  app.click(back[1], back[2]);
  assert.match(app.screen.innerHTML, /<h2>Оценка коллег<\/h2>/);
});
