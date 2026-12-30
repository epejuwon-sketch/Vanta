export interface RuntimeMetricsSnapshot {
  jobsScheduled: number;
  jobsClaimed: number;
  jobsCompleted: number;
  jobsFailed: number;
  jobsRetried: number;
  jobsEscalated: number;
  workerCrashes: number;
  leaseRecoveries: number;
  schedulerMisfires: number;
  policyDenials: number;
}

export class RuntimeMetrics {
  private readonly counters: RuntimeMetricsSnapshot = {
    jobsScheduled: 0,
    jobsClaimed: 0,
    jobsCompleted: 0,
    jobsFailed: 0,
    jobsRetried: 0,
    jobsEscalated: 0,
    workerCrashes: 0,
    leaseRecoveries: 0,
    schedulerMisfires: 0,
    policyDenials: 0,
  };

  public inc(key: keyof RuntimeMetricsSnapshot, by = 1): void {
    this.counters[key] += by;
  }

  public snapshot(): RuntimeMetricsSnapshot {
    return { ...this.counters };
  }
}
