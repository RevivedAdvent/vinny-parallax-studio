type Panel = 'controls' | 'inspector' | 'none';

export function bindStudioShell(root: HTMLElement, loading: () => boolean) {
  const nav = root.querySelector<HTMLElement>('.workspace-nav')!;
  const tabs = [...nav.querySelectorAll<HTMLButtonElement>('[data-tab]')];
  const project = root.querySelector<HTMLDetailsElement>('.project-menu')!;
  const trigger = project.querySelector('summary')!;
  const controls = root.querySelector<HTMLButtonElement>('#show-controls')!;
  const inspector = root.querySelector<HTMLButtonElement>('#show-inspector')!;
  const sidebar = root.querySelector<HTMLElement>('#side-nav')!;
  const narrow = window.matchMedia('(max-width: 1100px)');

  function closeProject(restoreFocus = false) {
    if (!project.open) return;
    project.open = false;
    if (restoreFocus) trigger.focus({ preventScroll: true });
  }

  document.addEventListener('pointerdown', event => {
    if (!event.composedPath().includes(project)) closeProject();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !project.open) return;
    event.preventDefault();
    closeProject(project.contains(document.activeElement));
  });
  project.addEventListener('click', event => {
    if ((event.target as Element).closest('.menu-pop button')) closeProject(true);
  });
  project.addEventListener('focusout', event => {
    if (event.relatedTarget instanceof Node && !project.contains(event.relatedTarget)) closeProject();
  });

  function revealTab(tab: HTMLButtonElement) {
    const { left, right } = tab.getBoundingClientRect();
    const navBounds = nav.getBoundingClientRect();
    if (left < navBounds.left) nav.scrollLeft += left - navBounds.left;
    if (right > navBounds.right) nav.scrollLeft += right - navBounds.right;
  }

  nav.addEventListener('keydown', event => {
    const index = tabs.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    const next = ({
      ArrowLeft: (index + tabs.length - 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    } as Record<string, number>)[event.key];
    if (next === undefined) return;
    event.preventDefault();
    tabs[next].focus({ preventScroll: true });
    revealTab(tabs[next]);
  });

  function setPanel(panel: Panel) {
    root.dataset.compactPanel = panel;
    controls.setAttribute('aria-expanded', String(panel === 'controls'));
    inspector.setAttribute('aria-expanded', String(panel === 'inspector'));
  }

  controls.onclick = () => setPanel(root.dataset.compactPanel === 'controls' ? 'none' : 'controls');
  inspector.onclick = () => setPanel(root.dataset.compactPanel === 'inspector' ? 'none' : 'inspector');

  root.addEventListener('click', event => {
    if (loading()) return;
    const item = (event.target as Element).closest<HTMLButtonElement>(
      '[data-preset], [data-parallax], [data-atmosphere], [data-move-edit], [data-depth-edit], [data-planes-edit], [data-effect-edit], [data-atmos-edit]',
    );
    if (!item || !event.composedPath().includes(sidebar)) return;
    if (narrow.matches) {
      setPanel('inspector');
      root.querySelector<HTMLElement>('#context-inspector')?.focus();
    } else if (!item.isConnected && event.detail === 0) {
      const attribute = item.getAttributeNames().find(name => name.startsWith('data-'))!;
      const value = CSS.escape(item.getAttribute(attribute)!);
      root.querySelector<HTMLButtonElement>(`#side-nav [${attribute}="${value}"]`)?.focus({ preventScroll: true });
    }
  });

  setPanel('controls');
  const labels: Record<string, [string, string]> = {
    story: ['Scenes', 'Inspector'],
    arrange: ['Layers', 'Properties'],
    animate: ['Camera moves', 'Settings'],
    parallax: ['Parallax effects', 'Settings'],
    atmosphere: ['Atmosphere effects', 'Settings'],
  };
  return {
    setPanel,
    update(workspace: string) {
      for (const tab of tabs) {
        const active = tab.dataset.tab === workspace;
        tab.classList.toggle('active', active);
        if (active) {
          tab.setAttribute('aria-current', 'page');
          revealTab(tab);
        } else {
          tab.removeAttribute('aria-current');
        }
      }
      const [toolLabel, inspectorLabel] = labels[workspace] ?? ['Tools', 'Inspector'];
      controls.textContent = toolLabel;
      inspector.textContent = inspectorLabel;
    },
  };
}
