import { simpleActivityOverrideColumns } from './activity-simple-draft-plan';
import { ActivityPublishProposalV2Service } from './activity-publish-proposal-v2.service';

const open = {
  visibilityCode: 'internal',
  registrationModeCode: 'open_apply',
  isPublicRegistration: true,
};
const invited = {
  visibilityCode: 'invitation',
  registrationModeCode: 'invitation_only',
  isPublicRegistration: false,
};
const closed = { ...open, isPublicRegistration: false };
const cases = [
  ['visibility alone', open, { visibilityCode: 'invitation' }, invited],
  ['mode alone', invited, { registrationModeCode: 'open_apply' }, invited],
  [
    'same mode on closed department',
    { ...closed, visibilityCode: 'department' },
    { registrationModeCode: 'open_apply' },
    { ...closed, visibilityCode: 'department' },
  ],
  ['same mode on closed team', closed, { registrationModeCode: 'open_apply' }, closed],
  [
    'leave invitation visibility',
    invited,
    { visibilityCode: 'department' },
    { ...invited, visibilityCode: 'department' },
  ],
  [
    'explicitly reopen',
    invited,
    { visibilityCode: 'department', registrationModeCode: 'open_apply' },
    { ...open, visibilityCode: 'department' },
  ],
  [
    'legacy default',
    { ...open, registrationModeCode: null },
    { visibilityCode: 'invitation' },
    invited,
  ],
  [
    'legacy closed',
    { ...closed, registrationModeCode: null },
    { registrationModeCode: 'open_apply' },
    closed,
  ],
  [
    'preserve paused',
    { ...closed, registrationModeCode: 'paused' },
    { visibilityCode: 'invitation' },
    { ...invited, registrationModeCode: 'paused' },
  ],
  [
    'preserve admin',
    { ...closed, registrationModeCode: 'admin_only' },
    { visibilityCode: 'invitation' },
    { ...invited, registrationModeCode: 'admin_only' },
  ],
  [
    'old invited draft changes visibility only',
    { ...open, visibilityCode: 'invitation' },
    { visibilityCode: 'internal' },
    { ...invited, visibilityCode: 'internal' },
  ],
  [
    'old invited draft echoes mode',
    { ...open, visibilityCode: 'invitation' },
    { visibilityCode: 'department', registrationModeCode: 'open_apply' },
    { ...invited, visibilityCode: 'department' },
  ],
  ['unchanged', closed, {}, closed],
] as const;
describe('registration fields at write time', () => {
  it('does not reopen when the old invitation-only visibility is the only changed value in a full proposal', () => {
    const next = { ...open, visibilityCode: 'invitation' };
    const service = Object.create(
      ActivityPublishProposalV2Service.prototype,
    ) as ActivityPublishProposalV2Service;
    service['applyActivityPatch'](next as never, open);
    expect(next).toEqual({ ...invited, visibilityCode: 'internal' });
  });
  it.each(cases)('simple draft %s', (_label, current, patch, expected) => {
    const columns = simpleActivityOverrideColumns(patch, current);
    expect({ ...current, ...columns }).toEqual(expected);
  });
  it.each(cases)('change proposal %s', (_label, current, patch, expected) => {
    const next = { ...current };
    const service = Object.create(
      ActivityPublishProposalV2Service.prototype,
    ) as ActivityPublishProposalV2Service;
    service['applyActivityPatch'](next as never, patch);
    expect(next).toEqual(expected);
  });
});
