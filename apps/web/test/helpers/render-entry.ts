/**
 * Bundling entry used only by render tests: re-exports the G2-16 components plus
 * React's server renderer so tests can assert on real HTML output without a DOM.
 */
export { createElement } from 'react';
export { renderToStaticMarkup } from 'react-dom/server';
export { ModelBadge, SafeModeBanner, StepRationale, RunFailureNotice } from '../../src/components/agent/ModelInfoPanel.tsx';
export { StepCard } from '../../src/components/agent/StepCard.tsx';
export { PlanPreview } from '../../src/components/agent/PlanPreview.tsx';
