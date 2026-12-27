import type { GitCommit, GitRef } from '../shared/types';

// geometry & palette mirror vscode's src/vs/workbench/contrib/scm/browser/scmHistory.ts
export const SWIMLANE_HEIGHT = 22;
export const SWIMLANE_WIDTH = 11;
const SWIMLANE_CURVE_RADIUS = 5;
const CIRCLE_RADIUS = 4;
const CIRCLE_STROKE_WIDTH = 2;

// scmGraph.foreground1..5 dark defaults
export const GRAPH_COLORS = ['#FFB000', '#DC267F', '#994F00', '#40B0A6', '#B66DFF'];
// scmGraph.historyItemRefColor (dark: charts.blue = editorInfo.foreground)
export const HEAD_REF_COLOR = '#59a4f9';
// scmGraph.historyItemRemoteRefColor (dark: charts.purple)
export const REMOTE_REF_COLOR = '#B180D7';
// scmGraph.historyItemBaseRefColor
export const BASE_REF_COLOR = '#EA5C00';
const FALLBACK_BADGE_COLOR = '#616161';

export interface GraphNode {
  id: string;
  color: string;
}

export interface HistoryRef extends GitRef {
  color: string;
}

export interface HistoryViewModel {
  commit: GitCommit;
  kind: 'HEAD' | 'node';
  inputSwimlanes: GraphNode[];
  outputSwimlanes: GraphNode[];
  refs: HistoryRef[];
}

function rot(index: number, modulo: number): number {
  return (modulo + (index % modulo)) % modulo;
}

function labelColor(
  commit: GitCommit,
  colorMap: Map<string, string | undefined>,
): string | undefined {
  for (const ref of commit.refs) {
    const color = colorMap.get(ref.id);
    if (color !== undefined) {
      return color;
    }
  }
  return undefined;
}

// ported from vscode toISCMHistoryItemViewModelArray (incoming/outgoing nodes omitted)
export function toHistoryViewModels(
  commits: GitCommit[],
  headHash: string,
  branch: string,
  upstream: string,
): HistoryViewModel[] {
  const headRefId = branch ? `refs/heads/${branch}` : 'HEAD';
  const remoteRefId = upstream ? `refs/remotes/${upstream}` : '';
  const colorMap = new Map<string, string | undefined>();
  colorMap.set(headRefId, HEAD_REF_COLOR);
  if (remoteRefId) {
    colorMap.set(remoteRefId, REMOTE_REF_COLOR);
  }

  const refOrder = (ref: HistoryRef): number => {
    if (ref.id === headRefId) {
      return 1;
    }
    if (remoteRefId && ref.id === remoteRefId) {
      return 2;
    }
    if (ref.kind === 'head') {
      return 3;
    }
    if (ref.kind === 'branch') {
      return 4;
    }
    if (ref.kind === 'remote') {
      return 5;
    }
    return 6;
  };

  let colorIndex = -1;
  const viewModels: HistoryViewModel[] = [];
  for (const commit of commits) {
    const kind: 'HEAD' | 'node' = commit.hash === headHash ? 'HEAD' : 'node';
    const inputSwimlanes = (viewModels[viewModels.length - 1]?.outputSwimlanes ?? []).map(
      (node) => ({ ...node }),
    );
    const outputSwimlanes: GraphNode[] = [];

    let firstParentAdded = false;
    if (commit.parents.length > 0) {
      for (const node of inputSwimlanes) {
        if (node.id === commit.hash) {
          if (!firstParentAdded) {
            outputSwimlanes.push({
              id: commit.parents[0],
              color: labelColor(commit, colorMap) ?? node.color,
            });
            firstParentAdded = true;
          }
          continue;
        }
        outputSwimlanes.push({ ...node });
      }
    }

    // unprocessed parent(s) (merge / fork lanes)
    for (let i = firstParentAdded ? 1 : 0; i < commit.parents.length; i++) {
      let color: string | undefined;
      if (i === 0) {
        color = labelColor(commit, colorMap);
      } else {
        const parent = commits.find((c) => c.hash === commit.parents[i]);
        color = parent ? labelColor(parent, colorMap) : undefined;
      }
      if (!color) {
        colorIndex = rot(colorIndex + 1, GRAPH_COLORS.length);
        color = GRAPH_COLORS[colorIndex];
      }
      outputSwimlanes.push({ id: commit.parents[i], color });
    }

    const inputIndex = inputSwimlanes.findIndex((n) => n.id === commit.hash);
    const circleIndex = inputIndex !== -1 ? inputIndex : inputSwimlanes.length;
    const circleColor =
      circleIndex < outputSwimlanes.length
        ? outputSwimlanes[circleIndex].color
        : circleIndex < inputSwimlanes.length
          ? inputSwimlanes[circleIndex].color
          : HEAD_REF_COLOR;

    const refs: HistoryRef[] = commit.refs.map((ref) => {
      const mapped = colorMap.get(ref.id);
      return { ...ref, color: mapped ?? circleColor ?? FALLBACK_BADGE_COLOR };
    });
    refs.sort((a, b) => refOrder(a) - refOrder(b) || a.name.localeCompare(b.name));

    viewModels.push({ commit, kind, inputSwimlanes, outputSwimlanes, refs });
  }
  return viewModels;
}

function svgEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function createPath(color: string, strokeWidth = 1): SVGPathElement {
  const path = svgEl('path', {
    fill: 'none',
    stroke: color,
    'stroke-width': strokeWidth,
    'stroke-linecap': 'round',
  }) as SVGPathElement;
  return path;
}

function drawCircle(index: number, radius: number, strokeWidth: number, color?: string): SVGCircleElement {
  const attrs: Record<string, string | number> = {
    cx: SWIMLANE_WIDTH * (index + 1),
    cy: SWIMLANE_WIDTH,
    r: radius,
    'stroke-width': strokeWidth,
  };
  if (color) {
    attrs.fill = color;
  }
  const circle = svgEl('circle', attrs) as SVGCircleElement;
  circle.classList.add(color ? 'graph-circle' : 'graph-hole');
  return circle;
}

function drawVerticalLine(x: number, y1: number, y2: number, color: string, strokeWidth = 1): SVGPathElement {
  const path = createPath(color, strokeWidth);
  path.setAttribute('d', `M ${x} ${y1} V ${y2}`);
  return path;
}

function findLastIndex(nodes: GraphNode[], id: string): number {
  for (let i = nodes.length - 1; i >= 0; i--) {
    if (nodes[i].id === id) {
      return i;
    }
  }
  return -1;
}

// ported from vscode renderSCMHistoryItemGraph
export function renderHistoryGraph(vm: HistoryViewModel, maxColumns: number): SVGSVGElement {
  const svg = svgEl('svg', { class: 'git-graph-svg' }) as SVGSVGElement;
  const commit = vm.commit;
  const inputSwimlanes = vm.inputSwimlanes;
  const outputSwimlanes = vm.outputSwimlanes;

  const inputIndex = inputSwimlanes.findIndex((node) => node.id === commit.hash);
  const circleIndex = inputIndex !== -1 ? inputIndex : inputSwimlanes.length;
  const circleColor =
    circleIndex < outputSwimlanes.length
      ? outputSwimlanes[circleIndex].color
      : circleIndex < inputSwimlanes.length
        ? inputSwimlanes[circleIndex].color
        : HEAD_REF_COLOR;

  let outputSwimlaneIndex = 0;
  for (let index = 0; index < inputSwimlanes.length; index++) {
    const color = inputSwimlanes[index].color;
    if (inputSwimlanes[index].id === commit.hash) {
      if (index !== circleIndex) {
        // base commit: diagonal from the incoming lane to the circle lane
        const d: string[] = [];
        d.push(`M ${SWIMLANE_WIDTH * (index + 1)} 0`);
        d.push(`A ${SWIMLANE_WIDTH} ${SWIMLANE_WIDTH} 0 0 1 ${SWIMLANE_WIDTH * index} ${SWIMLANE_WIDTH}`);
        d.push(`H ${SWIMLANE_WIDTH * (circleIndex + 1)}`);
        const path = createPath(color);
        path.setAttribute('d', d.join(' '));
        svg.appendChild(path);
      } else {
        outputSwimlaneIndex++;
      }
    } else if (
      outputSwimlaneIndex < outputSwimlanes.length &&
      inputSwimlanes[index].id === outputSwimlanes[outputSwimlaneIndex].id
    ) {
      if (index === outputSwimlaneIndex) {
        svg.appendChild(drawVerticalLine(SWIMLANE_WIDTH * (index + 1), 0, SWIMLANE_HEIGHT, color));
      } else {
        // lane shifts sideways with rounded curves
        const d: string[] = [];
        const x = SWIMLANE_WIDTH * (index + 1);
        const outX = SWIMLANE_WIDTH * (outputSwimlaneIndex + 1);
        d.push(`M ${x} 0`);
        d.push(`V 6`);
        d.push(`A ${SWIMLANE_CURVE_RADIUS} ${SWIMLANE_CURVE_RADIUS} 0 0 1 ${x - SWIMLANE_CURVE_RADIUS} ${SWIMLANE_HEIGHT / 2}`);
        d.push(`H ${outX + SWIMLANE_CURVE_RADIUS}`);
        d.push(`A ${SWIMLANE_CURVE_RADIUS} ${SWIMLANE_CURVE_RADIUS} 0 0 0 ${outX} ${SWIMLANE_HEIGHT / 2 + SWIMLANE_CURVE_RADIUS}`);
        d.push(`V ${SWIMLANE_HEIGHT}`);
        const path = createPath(color);
        path.setAttribute('d', d.join(' '));
        svg.appendChild(path);
      }
      outputSwimlaneIndex++;
    }
  }

  // extra parents: curve down into their own lane
  for (let i = 1; i < commit.parents.length; i++) {
    const parentOutputIndex = findLastIndex(outputSwimlanes, commit.parents[i]);
    if (parentOutputIndex === -1) {
      continue;
    }
    const px = SWIMLANE_WIDTH * parentOutputIndex;
    const d: string[] = [];
    d.push(`M ${px} ${SWIMLANE_HEIGHT / 2}`);
    d.push(`A ${SWIMLANE_WIDTH} ${SWIMLANE_WIDTH} 0 0 1 ${px + SWIMLANE_WIDTH} ${SWIMLANE_HEIGHT}`);
    d.push(`M ${px} ${SWIMLANE_HEIGHT / 2}`);
    d.push(`H ${SWIMLANE_WIDTH * (circleIndex + 1)} `);
    const path = createPath(outputSwimlanes[parentOutputIndex].color);
    path.setAttribute('d', d.join(' '));
    svg.appendChild(path);
  }

  if (inputIndex !== -1) {
    svg.appendChild(
      drawVerticalLine(SWIMLANE_WIDTH * (circleIndex + 1), 0, SWIMLANE_HEIGHT / 2, inputSwimlanes[inputIndex].color),
    );
  }
  if (commit.parents.length > 0) {
    svg.appendChild(
      drawVerticalLine(SWIMLANE_WIDTH * (circleIndex + 1), SWIMLANE_HEIGHT / 2, SWIMLANE_HEIGHT, circleColor),
    );
  }

  if (vm.kind === 'HEAD') {
    // hollow ring for HEAD
    svg.appendChild(drawCircle(circleIndex, CIRCLE_RADIUS + 3, CIRCLE_STROKE_WIDTH, circleColor));
    svg.appendChild(drawCircle(circleIndex, CIRCLE_STROKE_WIDTH, CIRCLE_RADIUS));
  } else if (commit.parents.length > 1) {
    // merge commit: ring
    svg.appendChild(drawCircle(circleIndex, CIRCLE_RADIUS + 2, CIRCLE_STROKE_WIDTH, circleColor));
    svg.appendChild(drawCircle(circleIndex, CIRCLE_RADIUS - 1, CIRCLE_STROKE_WIDTH, circleColor));
  } else {
    svg.appendChild(drawCircle(circleIndex, CIRCLE_RADIUS + 1, CIRCLE_STROKE_WIDTH, circleColor));
  }

  const columns = Math.max(maxColumns, 1);
  svg.setAttribute('width', String(SWIMLANE_WIDTH * (columns + 1)));
  svg.setAttribute('height', String(SWIMLANE_HEIGHT));
  svg.setAttribute('viewBox', `0 0 ${SWIMLANE_WIDTH * (columns + 1)} ${SWIMLANE_HEIGHT}`);
  return svg;
}
