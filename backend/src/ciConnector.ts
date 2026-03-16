// src/ciConnector.ts
// CI API clients for GitHub Actions, GitLab CI, Jenkins, CircleCI

import axios, { AxiosInstance } from 'axios';
import { CIRunResult, CIPlatform, NormalisedTestResult } from './types';
import { normalise } from './logNormaliser';

// ─── Factory ─────────────────────────────────────────────────

export function createCIConnector(platform?: CIPlatform): CIConnector {
  const p = (platform ?? process.env.CI_PLATFORM ?? 'github') as CIPlatform;
  switch (p) {
    case 'github':   return new GitHubConnector();
    case 'gitlab':   return new GitLabConnector();
    case 'jenkins':  return new JenkinsConnector();
    case 'circleci': return new CircleCIConnector();
    default:         throw new Error(`Unknown CI platform: ${p}`);
  }
}

export interface CIConnector {
  getLatestRun(repoSlug: string): Promise<CIRunResult>;
  getRunById(repoSlug: string, runId: string): Promise<CIRunResult>;
}

// ─── GitHub Actions ──────────────────────────────────────────

class GitHubConnector implements CIConnector {
  private client: AxiosInstance;

  constructor() {
    this.client = axios.create({
      baseURL: 'https://api.github.com',
      headers: {
        Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
  }

  async getLatestRun(repoSlug: string): Promise<CIRunResult> {
    const { data } = await this.client.get(
      `/repos/${repoSlug}/actions/runs?per_page=1&status=completed`
    );
    const run = data.workflow_runs[0];
    if (!run) throw new Error(`No completed runs found for ${repoSlug}`);
    return this.buildRunResult(repoSlug, run);
  }

  async getRunById(repoSlug: string, runId: string): Promise<CIRunResult> {
    const { data: run } = await this.client.get(
      `/repos/${repoSlug}/actions/runs/${runId}`
    );
    return this.buildRunResult(repoSlug, run);
  }

  private async buildRunResult(repoSlug: string, run: any): Promise<CIRunResult> {
    const testResults = await this.downloadTestArtifacts(repoSlug, run.id);
    return {
      runId: String(run.id),
      platform: 'github',
      repoSlug,
      branch: run.head_branch ?? 'unknown',
      conclusion: run.conclusion ?? 'unknown',
      startedAt: run.run_started_at ?? run.created_at,
      finishedAt: run.updated_at,
      testResults,
    };
  }

  private async downloadTestArtifacts(repoSlug: string, runId: number): Promise<NormalisedTestResult[]> {
    try {
      const { data } = await this.client.get(
        `/repos/${repoSlug}/actions/runs/${runId}/artifacts`
      );
      const junitArtifact = data.artifacts?.find(
        (a: any) => a.name?.toLowerCase().includes('junit') || a.name?.toLowerCase().includes('test')
      );
      if (!junitArtifact) return [];

      const { data: zipData } = await this.client.get(
        `/repos/${repoSlug}/actions/artifacts/${junitArtifact.id}/zip`,
        { responseType: 'arraybuffer' }
      );
      // In production, extract zip and parse XML. Simplified here:
      const content = Buffer.from(zipData).toString('utf-8');
      return normalise(content);
    } catch {
      return [];
    }
  }
}

// ─── GitLab CI ───────────────────────────────────────────────

class GitLabConnector implements CIConnector {
  private client: AxiosInstance;

  constructor() {
    const baseURL = process.env.GITLAB_URL ?? 'https://gitlab.com';
    this.client = axios.create({
      baseURL: `${baseURL}/api/v4`,
      headers: { 'PRIVATE-TOKEN': process.env.GITLAB_TOKEN ?? '' },
    });
  }

  async getLatestRun(repoSlug: string): Promise<CIRunResult> {
    const projectId = process.env.GITLAB_PROJECT_ID ?? repoSlug;
    const { data } = await this.client.get(
      `/projects/${encodeURIComponent(projectId)}/pipelines?per_page=1&status=success,failed`
    );
    const pipeline = data[0];
    if (!pipeline) throw new Error(`No pipelines found for project ${projectId}`);
    return this.buildRunResult(projectId, pipeline);
  }

  async getRunById(repoSlug: string, runId: string): Promise<CIRunResult> {
    const projectId = process.env.GITLAB_PROJECT_ID ?? repoSlug;
    const { data: pipeline } = await this.client.get(
      `/projects/${encodeURIComponent(projectId)}/pipelines/${runId}`
    );
    return this.buildRunResult(projectId, pipeline);
  }

  private async buildRunResult(projectId: string, pipeline: any): Promise<CIRunResult> {
    const testResults = await this.fetchTestReports(projectId, pipeline.id);
    return {
      runId: String(pipeline.id),
      platform: 'gitlab',
      repoSlug: projectId,
      branch: pipeline.ref ?? 'unknown',
      conclusion: pipeline.status === 'success' ? 'success' : 'failure',
      startedAt: pipeline.created_at,
      finishedAt: pipeline.updated_at,
      testResults,
    };
  }

  private async fetchTestReports(projectId: string, pipelineId: number): Promise<NormalisedTestResult[]> {
    try {
      const { data } = await this.client.get(
        `/projects/${encodeURIComponent(projectId)}/pipelines/${pipelineId}/test_report`
      );
      // GitLab returns structured test_suites
      const results: NormalisedTestResult[] = [];
      for (const suite of data.test_suites ?? []) {
        for (const tc of suite.test_cases ?? []) {
          results.push({
            testId: `${suite.name}::${tc.name}`.toLowerCase().replace(/\s+/g, '-'),
            testName: tc.name,
            suiteName: suite.name,
            filePath: tc.file ?? '',
            passed: tc.status === 'success',
            duration: (tc.execution_time ?? 0) * 1000,
            logWindow: (tc.system_output ?? '').slice(0, 1200),
            stackTrace: tc.stack_trace ?? '',
          });
        }
      }
      return results;
    } catch {
      return [];
    }
  }
}

// ─── Jenkins ─────────────────────────────────────────────────

class JenkinsConnector implements CIConnector {
  private client: AxiosInstance;

  constructor() {
    const jenkinsUrl = process.env.JENKINS_URL ?? 'http://localhost:8080';
    const user = process.env.JENKINS_USER ?? '';
    const token = process.env.JENKINS_TOKEN ?? '';
    this.client = axios.create({
      baseURL: jenkinsUrl,
      auth: { username: user, password: token },
    });
  }

  async getLatestRun(repoSlug: string): Promise<CIRunResult> {
    const { data } = await this.client.get(`/job/${repoSlug}/lastBuild/api/json`);
    return this.buildRunResult(repoSlug, data);
  }

  async getRunById(repoSlug: string, runId: string): Promise<CIRunResult> {
    const { data } = await this.client.get(`/job/${repoSlug}/${runId}/api/json`);
    return this.buildRunResult(repoSlug, data);
  }

  private async buildRunResult(repoSlug: string, build: any): Promise<CIRunResult> {
    const testResults = await this.fetchTestResults(repoSlug, build.number);
    return {
      runId: String(build.number),
      platform: 'jenkins',
      repoSlug,
      branch: build.actions?.find((a: any) => a.buildsByBranchName)
        ? Object.keys(build.actions.find((a: any) => a.buildsByBranchName).buildsByBranchName)[0]
        : 'unknown',
      conclusion: build.result === 'SUCCESS' ? 'success' : 'failure',
      startedAt: new Date(build.timestamp).toISOString(),
      finishedAt: new Date(build.timestamp + build.duration).toISOString(),
      testResults,
    };
  }

  private async fetchTestResults(repoSlug: string, buildNumber: number): Promise<NormalisedTestResult[]> {
    try {
      const { data } = await this.client.get(
        `/job/${repoSlug}/${buildNumber}/testReport/api/json`
      );
      const results: NormalisedTestResult[] = [];
      for (const suite of data.suites ?? []) {
        for (const tc of suite.cases ?? []) {
          results.push({
            testId: `${suite.name}::${tc.name}`.toLowerCase().replace(/\s+/g, '-'),
            testName: tc.name,
            suiteName: suite.name,
            filePath: tc.className ?? '',
            passed: tc.status === 'PASSED',
            duration: (tc.duration ?? 0) * 1000,
            logWindow: (tc.stdout ?? tc.errorDetails ?? '').slice(0, 1200),
            stackTrace: tc.errorStackTrace ?? '',
          });
        }
      }
      return results;
    } catch {
      return [];
    }
  }
}

// ─── CircleCI ────────────────────────────────────────────────

class CircleCIConnector implements CIConnector {
  private client: AxiosInstance;

  constructor() {
    this.client = axios.create({
      baseURL: 'https://circleci.com/api/v2',
      headers: { 'Circle-Token': process.env.CIRCLECI_TOKEN ?? '' },
    });
  }

  async getLatestRun(repoSlug: string): Promise<CIRunResult> {
    const [org, repo] = repoSlug.split('/');
    const slug = `gh/${org}/${repo}`;
    const { data } = await this.client.get(`/project/${slug}/pipeline?per_page=1`);
    const pipeline = data.items?.[0];
    if (!pipeline) throw new Error(`No pipelines found for ${slug}`);
    return this.buildRunResult(slug, pipeline);
  }

  async getRunById(repoSlug: string, runId: string): Promise<CIRunResult> {
    const { data: pipeline } = await this.client.get(`/pipeline/${runId}`);
    const [org, repo] = repoSlug.split('/');
    return this.buildRunResult(`gh/${org}/${repo}`, pipeline);
  }

  private async buildRunResult(slug: string, pipeline: any): Promise<CIRunResult> {
    const testResults = await this.fetchTestMetadata(pipeline.id);
    const workflows = await this.getWorkflows(pipeline.id);
    const status = workflows[0]?.status ?? 'unknown';
    return {
      runId: pipeline.id,
      platform: 'circleci',
      repoSlug: slug,
      branch: pipeline.vcs?.branch ?? 'unknown',
      conclusion: status === 'success' ? 'success' : status === 'failed' ? 'failure' : 'unknown',
      startedAt: pipeline.created_at,
      finishedAt: workflows[0]?.stopped_at ?? pipeline.created_at,
      testResults,
    };
  }

  private async getWorkflows(pipelineId: string): Promise<any[]> {
    try {
      const { data } = await this.client.get(`/pipeline/${pipelineId}/workflow`);
      return data.items ?? [];
    } catch {
      return [];
    }
  }

  private async fetchTestMetadata(pipelineId: string): Promise<NormalisedTestResult[]> {
    try {
      const workflows = await this.getWorkflows(pipelineId);
      const results: NormalisedTestResult[] = [];
      for (const wf of workflows) {
        const { data: jobs } = await this.client.get(`/workflow/${wf.id}/job`);
        for (const job of jobs.items ?? []) {
          const { data: tests } = await this.client.get(
            `/project/${job.project_slug}/${job.job_number}/tests`
          );
          for (const t of tests.items ?? []) {
            results.push({
              testId: `${t.classname}::${t.name}`.toLowerCase().replace(/\s+/g, '-'),
              testName: t.name,
              suiteName: t.classname,
              filePath: t.file ?? '',
              passed: t.result === 'success',
              duration: (t.run_time ?? 0) * 1000,
              logWindow: (t.message ?? '').slice(0, 1200),
              stackTrace: '',
            });
          }
        }
      }
      return results;
    } catch {
      return [];
    }
  }
}
