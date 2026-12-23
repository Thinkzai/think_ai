const test = require("node:test");
const assert = require("node:assert/strict");

const service = require("./src/live/liveService");
const controller = require("./src/live/liveController");

function response() {
    return {
        statusCode: 0,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
    };
}

function request(role, body = {}) {
    return {
        params: { id: "s1", messageId: "1" },
        body,
        user: { id: "7", name: "Test", role },
        app: { get: () => null },
    };
}

test.beforeEach(() => {
    service.createPoll = async () => ({ id: 1 });
    service.createBreakoutRoom = async () => ({ id: 1 });
    service.createSession = async () => ({ id: "s1" });
    service.updateSessionStatus = async () => ({ id: "s1" });
});

test("learners cannot create polls or breakout rooms", async () => {
    const pollResponse = response();
    await controller.createPoll(
        request("Learner", { question: "Ready to continue?", options: ["Yes", "No"] }),
        pollResponse
    );
    assert.equal(pollResponse.statusCode, 403);

    const breakoutResponse = response();
    await controller.createBreakoutRoom(request("Learner", { name: "Group A" }), breakoutResponse);
    assert.equal(breakoutResponse.statusCode, 403);
});

test("instructors can create polls and breakout rooms", async () => {
    const pollResponse = response();
    await controller.createPoll(
        request("Instructor", { question: "Ready to continue?", options: ["Yes", "No"] }),
        pollResponse
    );
    assert.equal(pollResponse.statusCode, 201);

    const breakoutResponse = response();
    await controller.createBreakoutRoom(
        request("Instructor", { name: "Group A" }),
        breakoutResponse
    );
    assert.equal(breakoutResponse.statusCode, 201);
});

test("learners can create meetings but cannot manage another host's meeting", async () => {
    const originalGet = service.getSession;
    try {
        const createResponse = response();
        await controller.createSession(request("Learner", { title: "Study group", durationMinutes: 30, participants: ["learner@example.test"] }), createResponse);
        assert.equal(createResponse.statusCode, 201);
        service.getSession = async () => ({ id: "s1", hostId: "another-user" });
        const statusResponse = response();
        await controller.updateSessionStatus(request("Learner", { status: "live" }), statusResponse);
        assert.equal(statusResponse.statusCode, 403);
    } finally { service.getSession = originalGet; }
});

test("a learner can start their own meeting", async () => {
    const originalGet = service.getSession;
    try {
        service.getSession = async () => ({ id: "s1", hostId: "7" });
        const res = response();
        await controller.updateSessionStatus(request("Learner", { status: "live" }), res);
        assert.equal(res.statusCode, 200);
    } finally { service.getSession = originalGet; }
});

test("posting a chat message broadcasts it to the session", async () => {
    const original = service.sendMessage;
    const message = { id: 42, text: "Hello", userId: "7" };
    const emitted = [];
    service.sendMessage = async () => message;
    const req = request("Instructor", { text: "Hello" });
    req.app.get = () => ({ of: (namespace) => ({ to: (room) => ({ emit: (event, data) => emitted.push({ namespace, room, event, data }) }) }) });
    try {
        const res = response();
        await controller.sendMessage(req, res);
        assert.equal(res.statusCode, 201);
        assert.deepEqual(emitted, [{ namespace: "/studio", room: "s1", event: "chat:new", data: message }]);
    } finally { service.sendMessage = original; }
});

test("chat-access changes broadcast the session and preserve authorization errors", async () => {
    const original = service.setChatDisabled;
    const emitted = [];
    const req = request("Instructor", { chatDisabled: true });
    req.app.get = () => ({ of: namespace => ({ to: room => ({ emit: (event, data) => emitted.push({ namespace, room, event, data }) }) }) });
    try {
        service.setChatDisabled = async () => ({ id: 's1', chatDisabled: true });
        const res = response();
        await controller.setChatDisabled(req, res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(emitted, [{ namespace: '/studio', room: 's1', event: 'session:state', data: { id: 's1', chatDisabled: true } }]);
        service.setChatDisabled = async () => { const error = new Error('Forbidden'); error.code = 'FORBIDDEN'; throw error; };
        const denied = response();
        await controller.setChatDisabled(req, denied);
        assert.equal(denied.statusCode, 403);
    } finally { service.setChatDisabled = original; }
});
