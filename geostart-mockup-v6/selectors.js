const pickerNames = {
  pickup_point: 'Пункт выдачи',
  pickup_point_multi: 'Мультибрендовый ПВЗ',
  beauty_salon: 'Салон красоты',
  bakery: 'Пекарня',
};

for (const host of document.querySelectorAll('[data-picker]')) {
  const select = host.querySelector('select');
  const names = window.previewCatalog[host.dataset.picker];
  const label = select.getAttribute('aria-label');
  const trigger = document.createElement('button');
  const caption = document.createElement('span');
  const panel = document.createElement('div');
  const options = document.createElement('div');
  trigger.type = 'button';
  trigger.className = 'picker-trigger';
  trigger.setAttribute('role', 'combobox');
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-label', label);
  trigger.setAttribute('aria-controls', `${select.id}-options`);
  trigger.append(caption);
  panel.className = 'picker-panel';
  panel.hidden = true;
  options.id = `${select.id}-options`;
  options.setAttribute('role', 'listbox');
  options.setAttribute('aria-label', label);
  panel.append(options);
  host.append(trigger, panel);
  let active = 0;

  function refresh() {
    const current = names[select.selectedIndex];
    caption.textContent = pickerNames[current.code] ?? current.name;
    trigger.setAttribute('aria-label', `${label}: ${current.name}`);
    trigger.title = current.name;
    for (const [i, choice] of [...options.children].entries()) {
      choice.setAttribute('aria-selected', String(i === select.selectedIndex));
    }
  }

  function highlight(index) {
    active = (index + names.length) % names.length;
    for (const [i, choice] of [...options.children].entries()) {
      choice.classList.toggle('is-active', i === active);
    }
    const option = options.children[active];
    trigger.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({block: 'nearest'});
  }

  function toggle(open) {
    panel.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
    if (open) highlight(select.selectedIndex);
    else trigger.removeAttribute('aria-activedescendant');
  }

  function choose(index) {
    const changed = select.selectedIndex !== index;
    select.selectedIndex = index;
    refresh();
    if (changed) select.dispatchEvent(new Event('change', {bubbles: true}));
    toggle(false);
    trigger.focus();
  }

  for (const [index, item] of names.entries()) {
    const native = document.createElement('option');
    native.value = item.code;
    native.textContent = item.name;
    select.append(native);
    const choice = document.createElement('button');
    choice.id = `${options.id}-${index}`;
    choice.type = 'button';
    choice.tabIndex = -1;
    choice.setAttribute('role', 'option');
    const text = document.createElement('span');
    text.textContent = item.name;
    choice.append(text);
    choice.addEventListener('click', () => choose(index));
    options.append(choice);
  }

  refresh();
  select.addEventListener('change', refresh);
  trigger.addEventListener('click', () => toggle(panel.hidden));
  trigger.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !panel.hidden) {
      event.preventDefault();
      event.stopPropagation();
      toggle(false);
    } else if (event.key === 'Tab') {
      toggle(false);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (panel.hidden) toggle(true);
      else highlight(active + (event.key === 'ArrowDown' ? 1 : -1));
    } else if (!panel.hidden && (event.key === 'Home' || event.key === 'End')) {
      event.preventDefault();
      highlight(event.key === 'Home' ? 0 : names.length - 1);
    } else if (!panel.hidden && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      choose(active);
    }
  });
  document.addEventListener('pointerdown', (event) => {
    if (!host.contains(event.target)) toggle(false);
  });
}
