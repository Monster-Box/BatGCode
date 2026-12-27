export type BottomTab = 'problems' | 'terminal';

export interface BottomPanelCallbacks {
  onStage(tab: BottomTab, visible: boolean): void;
}

// shared bottom panel card: problems & terminal are tabs inside the same panel
export class BottomPanel {
  private readonly callbacks: BottomPanelCallbacks;
  private readonly el: HTMLElement;
  private readonly tabProblems: HTMLButtonElement;
  private readonly tabTerminal: HTMLButtonElement;
  private readonly problemsActions: HTMLElement;
  private readonly terminalActions: HTMLElement;
  private readonly problemsBody: HTMLElement;
  private readonly terminalBody: HTMLElement;
  private active: BottomTab = 'problems';

  constructor(callbacks: BottomPanelCallbacks) {
    this.callbacks = callbacks;
    this.el = document.getElementById('panel') as HTMLElement;
    this.tabProblems = document.getElementById('panel-tab-problems') as HTMLButtonElement;
    this.tabTerminal = document.getElementById('panel-tab-terminal') as HTMLButtonElement;
    this.problemsActions = document.getElementById('problems-actions') as HTMLElement;
    this.terminalActions = document.getElementById('terminal-actions') as HTMLElement;
    this.problemsBody = document.getElementById('problems-list') as HTMLElement;
    this.terminalBody = document.getElementById('terminal-body') as HTMLElement;
    this.tabProblems.addEventListener('click', () => this.open('problems'));
    this.tabTerminal.addEventListener('click', () => this.open('terminal'));
    this.wireResize();
    this.applyStage();
  }

  private wireResize(): void {
    const handle = document.getElementById('panel-resize') as HTMLElement;
    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const startY = e.clientY;
      const startHeight = this.el.getBoundingClientRect().height;
      const onMove = (ev: MouseEvent): void => {
        const next = Math.min(
          Math.max(startHeight + (startY - ev.clientY), 100),
          window.innerHeight * 0.7,
        );
        this.el.style.height = `${next}px`;
      };
      const onUp = (): void => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }

  isOpen(): boolean {
    return !this.el.hidden;
  }

  getTab(): BottomTab {
    return this.active;
  }

  open(tab: BottomTab): void {
    this.el.hidden = false;
    this.active = tab;
    this.applyStage();
  }

  toggle(tab: BottomTab): void {
    if (!this.el.hidden && this.active === tab) {
      this.hide();
    } else {
      this.open(tab);
    }
  }

  hide(): void {
    if (this.el.hidden) {
      return;
    }
    this.el.hidden = true;
    this.applyStage();
  }

  private applyStage(): void {
    const visible = !this.el.hidden;
    const problemsVisible = visible && this.active === 'problems';
    const terminalVisible = visible && this.active === 'terminal';
    this.tabProblems.classList.toggle('active', this.active === 'problems');
    this.tabTerminal.classList.toggle('active', this.active === 'terminal');
    this.problemsActions.hidden = !problemsVisible;
    this.problemsBody.hidden = !problemsVisible;
    this.terminalActions.hidden = !terminalVisible;
    this.terminalBody.hidden = !terminalVisible;
    this.callbacks.onStage('problems', problemsVisible);
    this.callbacks.onStage('terminal', terminalVisible);
  }
}
