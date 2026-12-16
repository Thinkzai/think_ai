import { render, screen } from '@testing-library/react-native';
import { CopilotFeedbackTrendChart } from './CopilotFeedbackTrendChart';
test('shows the daily percentage and both rating counts', () => {
  render(<CopilotFeedbackTrendChart points={[{ day: '2026-12-04', up: 2, down: 1, positivePercent: 66.67 }, { day: '2026-12-05', up: 0, down: 1, positivePercent: 0 }]} />);
  expect(screen.getByLabelText('Daily feedback trend')).toBeTruthy();
  expect(screen.getByText('2026-12-04: 66.67% positive · 2 helpful · 1 not helpful')).toBeTruthy();
  expect(screen.getByText('2026-12-05: 0% positive · 0 helpful · 1 not helpful')).toBeTruthy();
});
test('shows an empty state without inventing a score', () => {
  render(<CopilotFeedbackTrendChart points={[]} />);
  expect(screen.getByText('No feedback for this period.')).toBeTruthy();
});
