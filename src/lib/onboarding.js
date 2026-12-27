export const hasImportedAccount = user => Boolean(user?.app_metadata?.teamtrack_import_batch)

export async function getPasswordChangeRequired(client, user) {
  if (!hasImportedAccount(user)) return false
  const { data, error } = await client.rpc('account_password_change_required')
  if (error || typeof data !== 'boolean') throw new Error('Unable to check first-login status. Please retry.')
  return data
}

export function validateNewPassword(password, confirmation) {
  if (password.length < 12) return 'Use at least 12 characters for your new password.'
  if (password !== confirmation) return 'The passwords do not match.'
  return null
}
