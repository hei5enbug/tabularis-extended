import { missingGeometry, type MissingGeometry } from "../attributes";
import { rowProblemText, warningText } from "../messages";
import type { FeaturePage, LayerSource } from "../models";
import { formatCount, useText } from "../text";

const LISTED_PROBLEMS = 50;
const MISSING_ROWS: [kind: MissingGeometry, label: string][] = [["null", "값이 없는 행 {{count}}개"], ["empty", "빈 도형 {{count}}개"], ["unknown", "좌표가 없는 행 {{count}}개"]];

export function LayerProblems({ page, source }: { page: FeaturePage; source: LayerSource }) {
  const text = useText();
  const missing = page.features.filter(feature => feature.geometry === null).map(feature => missingGeometry(feature, source));
  const hidden = missing.length + page.feature_errors.length;
  if (!hidden && !page.warnings.length) return null;
  const unlisted = page.feature_errors.length - LISTED_PROBLEMS;
  return <details className="spatial-problems">
    <summary>{hidden ? text("problems.hidden", "지도에 표시하지 못한 행 {{count}}개", { count: formatCount(hidden) }) : text("problems.notes", "참고 사항 {{count}}개", { count: page.warnings.length })}</summary>
    <ul>
      {MISSING_ROWS.map(([kind, label]) => {
        const count = missing.filter(value => value === kind).length;
        return count ? <li key={kind}>{text(`problems.${kind}`, label, { count: formatCount(count) })}</li> : null;
      })}
      {page.feature_errors.slice(0, LISTED_PROBLEMS).map(problem => <li key={problem.index} title={problem.code}>{text("problems.row", "{{row}}번째 행: {{reason}}", { row: problem.index + 1, reason: rowProblemText(problem.code) })}</li>)}
      {unlisted > 0 ? <li>{text("problems.more", "그 밖에 {{count}}개", { count: formatCount(unlisted) })}</li> : null}
      {page.warnings.map(warning => <li key={warning} title={warning}>{warningText(warning)}</li>)}
    </ul>
  </details>;
}
