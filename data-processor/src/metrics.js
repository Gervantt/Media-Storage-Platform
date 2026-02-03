const client = require("prom-client");

const register = new client.Registry();
client.collectDefaultMetrics({ register });

const jobsTotal = new client.Counter({
  name: "processor_jobs_total",
  help: "Total number of processed jobs",
  labelNames: ["result"],
  registers: [register],
});

const jobDuration = new client.Histogram({
  name: "processor_job_duration_seconds",
  help: "Job duration in seconds",
  labelNames: ["type"],
  registers: [register],
});

async function metricsHandler(req, res) {
  res.set("Content-Type", register.contentType);
  res.end(await register.metrics());
}

module.exports = { register, jobsTotal, jobDuration, metricsHandler };
