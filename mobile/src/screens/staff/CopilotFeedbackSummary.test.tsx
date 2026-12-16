import { render, screen } from '@testing-library/react-native';
import { CopilotFeedbackSummary } from './CopilotFeedbackSummary';

test('shows aggregate feedback score and counts', () => {
  render(<CopilotFeedbackSummary summary={{ up: 3, down: 1, total: 4, positivePercent: 75 }} />);
  expect(screen.getByText('75% positive')).toBeTruthy();
  expect(screen.getByText('3 helpful · 1 not helpful · 4 total')).toBeTruthy();
});
test('shows an empty state instead of inventing a score', () => {
  render(<CopilotFeedbackSummary summary={{ up: 0, down: 0, total: 0, positivePercent: null }} />);
  expect(screen.getByText('No feedback received yet.')).toBeTruthy();
});
