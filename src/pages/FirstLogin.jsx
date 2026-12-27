import React, { useState } from 'react'
import { Navigate, Link } from 'react-router-dom'
import { Loader, LockKeyhole, ShieldCheck } from 'lucide-react'
import { useAuth } from '../hooks/useAuth'
import { supabase } from '../lib/supabaseClient'
import { validateNewPassword } from '../lib/onboarding'
import Navbar from '../components/Navbar'

const primaryButton = 'mt-6 w-full rounded-xl bg-brand-600 px-4 py-3 font-semibold text-white hover:bg-brand-500 disabled:opacity-50'
const passwordInput = 'mt-2 w-full rounded-xl border border-dark-700 bg-dark-950 px-4 py-3 text-white outline-none focus:border-brand-500 disabled:opacity-50'

export default function FirstLogin() {
  const { user, profile, loading, passwordChangeRequired, onboardingError, refreshOnboarding, refreshProfile, logout } = useAuth()
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const [completed, setCompleted] = useState(false)
  const [mfaRequest, setMfaRequest] = useState(0)

  if (loading) return <div className="min-h-screen flex items-center justify-center"><Loader className="animate-spin" /></div>
  if (!user) return <Navigate to="/login" replace />
  if (!passwordChangeRequired && !completed && !saving) return <Navigate to="/" replace />

  const submit = async event => {
    event.preventDefault()
    const validation = validateNewPassword(password, confirmation)
    if (validation) return setError(validation)
    setSaving(true)
    setError(null)
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password })
      if (updateError) throw updateError
      if (await refreshOnboarding(user)) throw new Error('Your password was updated, but setup could not be confirmed. Please retry the status check.')
      setPassword('')
      setConfirmation('')
      setCompleted(true)
      await refreshProfile()
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const retryStatus = async () => {
    setSaving(true)
    if (!(await refreshOnboarding(user))) {
      setCompleted(true)
      await refreshProfile()
    }
    setSaving(false)
  }

  return <div className="min-h-screen bg-dark-950 text-slate-100">
    {completed && <Navbar mfaSetupRequest={mfaRequest} />}
    <main className="mx-auto max-w-lg px-6 py-16">
      <section className="rounded-2xl border border-dark-700 bg-dark-900 p-8 shadow-xl">
        {completed ? <>
          <ShieldCheck className="mb-4 h-10 w-10 text-emerald-400" />
          <h1 className="text-2xl font-bold">Your password is ready</h1>
          <p className="mt-3 text-slate-300">You can enable MFA for an extra sign-in check, or continue to your workspace and set it up later from your profile menu.</p>
          {profile?.totp_secret
            ? <p className="mt-6 text-emerald-400">MFA is enabled for your account.</p>
            : <button className={primaryButton} onClick={() => setMfaRequest(value => value + 1)}>Enable MFA</button>}
          <Link className="mt-3 flex w-full justify-center rounded-xl border border-dark-700 px-4 py-3 hover:bg-dark-800" to="/">Continue to TeamTrack</Link>
        </> : <>
          <LockKeyhole className="mb-4 h-10 w-10 text-brand-400" />
          <h1 className="text-2xl font-bold">Choose your own password</h1>
          <p className="mt-3 text-slate-300">Welcome to TeamTrack. Replace your temporary password before opening your workspace.</p>
          <p className="mt-2 break-all text-sm text-slate-400">{user.email}</p>
          <form onSubmit={submit} className="mt-6 space-y-4">
            <label className="block text-sm">New password
              <input className={passwordInput} type="password" autoComplete="new-password" minLength={12} required value={password} onChange={event => setPassword(event.target.value)} disabled={saving || Boolean(onboardingError)} />
            </label>
            <label className="block text-sm">Confirm new password
              <input className={passwordInput} type="password" autoComplete="new-password" minLength={12} required value={confirmation} onChange={event => setConfirmation(event.target.value)} disabled={saving || Boolean(onboardingError)} />
            </label>
            <p className="text-xs text-slate-400">Use at least 12 characters and a password you do not use elsewhere.</p>
            {(error || onboardingError) && <p role="alert" className="text-sm text-red-400">{error || onboardingError}</p>}
            <button className={primaryButton} type="submit" disabled={saving || Boolean(onboardingError)}>{saving ? 'Saving…' : 'Change password'}</button>
          </form>
          <button className="mt-4 text-sm text-brand-400" onClick={retryStatus} disabled={saving}>Retry status check</button>
          <button className="ml-5 mt-4 text-sm text-slate-400" onClick={logout} disabled={saving}>Sign out</button>
        </>}
      </section>
    </main>
  </div>
}
