import express, { Request, Response } from "express";
import cors from "cors";
import helmet from "helmet";
import { authRouter } from "./routes/auth";
import { projectsRouter } from "./routes/projects";
import { queuesRouter } from "./routes/queues";
import { retryPoliciesRouter } from "./routes/retryPolicies";
import { jobsRouter } from "./routes/jobs";
import { workersRouter } from "./routes/workers";
import { dlqRouter } from "./routes/dlq";
import { metricsRouter } from "./routes/metrics";
import { errorHandler, notFoundHandler } from "./middleware/error";
import { logger } from "./utils/logger";

export function createApp() {
  const app = express();

  app.use(helmet());
  app.use(cors());
  app.use(express.json({ limit: "1mb" }));

  // Lightweight request logging.
  app.use((req: Request, _res: Response, next) => {
    logger.debug("request", { method: req.method, path: req.path });
    next();
  });

  app.get("/health", (_req, res) => res.json({ status: "ok", ts: new Date().toISOString() }));

  app.use("/api/auth", authRouter);
  app.use("/api/projects", projectsRouter);
  app.use("/api/queues", queuesRouter);
  app.use("/api/retry-policies", retryPoliciesRouter);
  app.use("/api/workers", workersRouter);
  app.use("/api/metrics", metricsRouter);
  // jobs & dlq routers mount several top-level paths (/queues/:id/jobs, /jobs, /dlq)
  app.use("/api", jobsRouter);
  app.use("/api", dlqRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
