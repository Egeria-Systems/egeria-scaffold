function jobsGroup(group, profile, selections) {
  const cases = Object.entries(selections).map(([kind, selection]) => ({
    kind,
    name: kind === "runtime"
      ? `${profile} jobs generation verifies its actual runtime before persisting confirmed state`
      : `${profile} environment jobs prepare all targets with independent selected services ${JSON.stringify(selection)}`,
    request: { profile, projectName: `jobs-${profile}`, displayName: `Jobs ${profile}`, backgroundJobDelivery: true, ...selection },
    selection,
  }));
  return { group, profile, cases };
}

export const generatedJobGroups = [
  jobsGroup("portfolio", "portfolio", { runtime: {}, environment: {} }),
  jobsGroup("site", "site", {
    runtime: { transactionalEmailResend: true },
    environment: { transactionalEmailResend: true, multilingual: true },
  }),
  jobsGroup("app-runtime", "app", { runtime: { applicationPersistence: true } }),
  jobsGroup("app-environment-persistence", "app", { environment: { applicationPersistence: true } }),
  jobsGroup("app-environment-persistence-email", "app", {
    environment: { applicationPersistence: true, transactionalEmailResend: true },
  }),
];
