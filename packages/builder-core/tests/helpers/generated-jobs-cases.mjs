function jobsGroup(group, profile, kind, selection, explicitContext = false) {
  const cases = [{
    kind,
    name: kind === "runtime"
      ? `${profile} jobs generation verifies its actual runtime before persisting confirmed state`
      : `${profile} environment jobs prepare all targets with independent selected services ${JSON.stringify(selection)}`,
    request: { profile, projectName: `jobs-${profile}`, displayName: `Jobs ${profile}`, backgroundJobDelivery: true, ...selection },
    selection,
    explicitContext,
  }];
  return { group, profile, cases };
}

export const generatedJobGroups = [
  jobsGroup("portfolio", "portfolio", "environment", {}),
  jobsGroup("site", "site", "environment", { transactionalEmailResend: true, multilingual: true }, true),
  jobsGroup("site-runtime", "site", "runtime", { transactionalEmailResend: true }),
  jobsGroup("app-environment-persistence", "app", "environment", { applicationPersistence: true }),
  jobsGroup("app-environment-persistence-email", "app", "environment", { applicationPersistence: true, transactionalEmailResend: true }, true),
];
