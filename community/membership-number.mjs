// Match the permanent database-issued number: positive row ID padded to six
// digits, never the internal zero placeholder or a noncanonical alias.
export const validMembershipNumber = value =>
  typeof value === 'string' &&
  /^AT-(?:[0-9]{6}|[1-9][0-9]{6,17})$/.test(value) &&
  value !== 'AT-000000';
