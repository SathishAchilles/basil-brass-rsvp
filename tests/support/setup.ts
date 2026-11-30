// Every test runs offline: in-process database, fake Gemini, no real email.
process.env.DB_DRIVER = "pglite";
delete process.env.DATABASE_URL;
delete process.env.RESEND_API_KEY;
delete process.env.MOCK_RECIPIENT;
process.env.GEMINI_API_KEY = "test-key";
process.env.GEMINI_BASE_URL = "http://fake-gemini.local";
