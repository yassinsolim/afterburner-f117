import { JET_IDS, JETS, type JetId } from '../aircraft/specs';
import { saveSettings, type Settings } from '../app/settings';
import { loadRuns } from '../missions/leaderboard';
import { MISSION_IDS, MISSIONS, type MissionId } from '../missions/missions';
import type { Quality } from '../render/stage';

export const $ = <T extends HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;

export interface MenuEvents {
  jet(id: JetId): void;
  launch(): void;
  volume(v: number): void;
}

function choice(name: string, value: string, title: string, detail: string, checked: boolean): HTMLLabelElement {
  const label = document.createElement('label');
  label.className = 'pick';
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = name;
  input.value = value;
  input.checked = checked;
  const box = document.createElement('span');
  const small = document.createElement('small');
  small.textContent = detail;
  box.append(title, small);
  label.append(input, box);
  return label;
}

function pairs(list: HTMLElement, rows: [string, string | HTMLElement][]): void {
  list.replaceChildren(
    ...rows.flatMap(([name, value]) => {
      const dt = document.createElement('dt');
      dt.textContent = name;
      const dd = document.createElement('dd');
      dd.append(value);
      return [dt, dd];
    }),
  );
}

/** Jet and mission choice, options and the canyon leaderboard. */
export class Menu {
  constructor(
    private readonly settings: Settings,
    events: MenuEvents,
  ) {
    const jets = $('#jets');
    for (const id of JET_IDS) jets.append(choice('jet', id, JETS[id].name, JETS[id].nickname, id === settings.jet));
    const missions = $('#missions');
    for (const id of MISSION_IDS) {
      missions.append(choice('mission', id, MISSIONS[id].name, MISSIONS[id].place.split(', ')[1], id === settings.mission));
    }
    const form = $<HTMLFormElement>('#setup');
    form.addEventListener('change', () => {
      const data = new FormData(form);
      const jet = data.get('jet') as JetId;
      if (jet !== settings.jet) events.jet(jet);
      settings.jet = jet;
      settings.mission = data.get('mission') as MissionId;
      saveSettings(settings);
      this.refresh();
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      events.launch();
    });

    for (const b of document.querySelectorAll<HTMLElement>('[data-open]')) {
      b.addEventListener('click', () => $<HTMLDialogElement>(`#${b.dataset.open}`).showModal());
    }
    const scheme = $<HTMLSelectElement>('#scheme');
    const mouse = $<HTMLInputElement>('#mouse-aim');
    const invert = $<HTMLInputElement>('#invert');
    const volume = $<HTMLInputElement>('#volume');
    const quality = $<HTMLSelectElement>('#quality');
    const note = $('#quality-note');
    const options = $<HTMLDialogElement>('#options');
    const loaded = settings.quality;
    scheme.value = settings.scheme;
    mouse.checked = settings.mouseAim;
    invert.checked = settings.invert;
    volume.value = String(settings.volume);
    quality.value = settings.quality;
    options.addEventListener('input', () => {
      settings.scheme = scheme.value as Settings['scheme'];
      settings.mouseAim = mouse.checked;
      settings.invert = invert.checked;
      settings.volume = Number(volume.value);
      settings.quality = quality.value as Quality;
      note.hidden = settings.quality === loaded;
      events.volume(settings.volume);
      saveSettings(settings);
    });
    options.addEventListener('close', () => {
      if (settings.quality !== loaded) location.reload();
    });
    this.refresh();
  }

  refresh(): void {
    const jet = JETS[this.settings.jet];
    const mission = MISSIONS[this.settings.mission];
    $('#jet-blurb').textContent = `${jet.role}. ${jet.blurb}`;
    $('#mission-brief').textContent = mission.brief;
    const bar = (v: number): HTMLElement => {
      const i = document.createElement('i');
      i.style.transform = `scaleX(${v})`;
      return i;
    };
    const { speed, agility, stealth, payload } = jet.ratings;
    pairs($('#ratings'), [
      ['Speed', bar(speed)],
      ['Agility', bar(agility)],
      ['Stealth', bar(stealth)],
      ['Payload', bar(payload)],
    ]);
    const board = $('#board');
    const runs = mission.id === 'canyon' ? loadRuns(localStorage) : [];
    board.hidden = runs.length === 0;
    board.replaceChildren(
      ...runs.map((r, i) => {
        const li = document.createElement('li');
        li.textContent = `${i + 1}. ${r.time.toFixed(2)} s ${JETS[r.jet]?.name ?? ''}`;
        return li;
      }),
    );
  }

  /** Keeps the option in step when it is switched with a key in flight. */
  syncMouse(): void {
    $<HTMLInputElement>('#mouse-aim').checked = this.settings.mouseAim;
  }

  debrief(won: boolean, reason: string, rows: [string, string][]): void {
    const panel = $('#debrief');
    panel.classList.toggle('won', won);
    panel.classList.toggle('lost', !won);
    $('#debrief-title').textContent = won ? 'Mission complete' : 'Mission failed';
    $('#debrief-reason').textContent = reason;
    pairs($('#debrief-stats'), rows);
  }
}
