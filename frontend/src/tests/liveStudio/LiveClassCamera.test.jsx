import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { LiveClassSession } from '../../pages/liveStudio/LiveClassStudio';

vi.mock('../../hooks/useStudioSocket', () => ({
  useStudioSocket: () => ({ mode: 'disconnected', emit: () => {}, subscribe: () => () => {}, events: {} }),
}));
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));

afterEach(() => vi.unstubAllGlobals());

it('attaches the camera stream after the video mounts and stops it on unmount', async () => {
  const stop = vi.fn();
  const stream = { getTracks: () => [{ stop }] };
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn().mockResolvedValue(stream) } });
  const { container, unmount } = render(<MemoryRouter initialEntries={['/live-studio/session-1']}><Routes><Route path="/live-studio/:sessionId" element={<LiveClassSession sessionId="session-1" />} /></Routes></MemoryRouter>);
  fireEvent.click(screen.getByTitle('Toggle Camera'));
  await waitFor(() => expect(container.querySelector('video')?.srcObject).toBe(stream));
  unmount();
  expect(stop).toHaveBeenCalledOnce();
});
