import { act, fireEvent, render } from "@testing-library/react-native";
import { request } from "@/lms/api";
import { ContextQualityPanel } from "@/lms/screens/ContextQualityPanel";

jest.mock("@/lms/api", () => ({ request: jest.fn() }));
jest.mock("@/lms/LmsProvider", () => ({
  useLms: () => ({ session: { token: "admin-token" } }),
}));
const mockRequest = jest.mocked(request);
beforeEach(() => mockRequest.mockReset());

test("invalid lesson IDs never call the API", async () => {
  const view = render(<ContextQualityPanel />);
  fireEvent.press(view.getByText("Check lesson quality"));
  await view.findByText("Enter a positive lesson ID.");
  expect(mockRequest).not.toHaveBeenCalled();
});

test("admin sees server quality flags and remediation suggestions", async () => {
  mockRequest.mockResolvedValue({ score: 33, flagged: true, transcriptCoverage: null, issues: ["Add timed captions."] });
  const view = render(<ContextQualityPanel />);
  fireEvent.changeText(view.getByLabelText("Lesson ID"), "5");
  fireEvent.press(view.getByText("Check lesson quality"));
  await view.findByText("Quality score: 33%");
  expect(view.getByText("Add timed captions.")).toBeTruthy();
  expect(view.getByText("Transcript coverage unavailable")).toBeTruthy();
  expect(mockRequest).toHaveBeenCalledWith("/copilot/context-quality/5", expect.objectContaining({ token: "admin-token", requireCurrentSession: true }));
});

test("unavailable company endpoint is reported without invented quality results", async () => {
  mockRequest.mockRejectedValue(new Error("Copilot is not available on this server yet."));
  const view = render(<ContextQualityPanel />);
  fireEvent.changeText(view.getByLabelText("Lesson ID"), "5");
  fireEvent.press(view.getByText("Check lesson quality"));
  await view.findByText("Copilot is not available on this server yet.");
  expect(view.queryByText(/Quality score:/)).toBeNull();
});

test("late response for a previously selected lesson is discarded", async () => {
  let finish!: (value: unknown) => void;
  mockRequest.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const view = render(<ContextQualityPanel />);
  fireEvent.changeText(view.getByLabelText("Lesson ID"), "5");
  fireEvent.press(view.getByText("Check lesson quality"));
  fireEvent.changeText(view.getByLabelText("Lesson ID"), "6");
  await act(async () => { finish({ score: 100, flagged: false, transcriptCoverage: 99, issues: [] }); });
  expect(view.queryByText("Quality score: 100%")).toBeNull();
});
