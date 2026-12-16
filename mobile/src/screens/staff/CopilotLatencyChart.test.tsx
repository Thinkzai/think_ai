import { render, screen } from '@testing-library/react-native';
import { CopilotLatencyChart } from './CopilotLatencyChart';
test('displays measured values with an accessible chart label', () => {
  render(<CopilotLatencyChart points={[{ day: '2026-12-04', feature: 'chat', measuredCount: 3, averageLatencyMs: 42 }, { day: '2026-12-05', feature: 'hint', measuredCount: 1, averageLatencyMs: 0 }]} />);
  expect(screen.getByLabelText('Daily average latency in milliseconds')).toBeTruthy();
  expect(screen.getByText('2026-12-04 · chat: 42 ms average (3 measured)')).toBeTruthy();
  expect(screen.getByText('2026-12-05 · hint: 0 ms average (1 measured)')).toBeTruthy();
});
test('provides an explicit empty state', () => {
  render(<CopilotLatencyChart points={[]} />);
  expect(screen.getByText('No latency measurements for this period.')).toBeTruthy();
});
