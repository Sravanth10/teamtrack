import React from 'react'
import { Navigate } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import { Loader } from 'lucide-react'

// User must be logged in, approved, verified, AND have role = admin or supervisor
export const AdminRoute = ({ children }) => {
  const { user, profile, loading, passwordChangeRequired } = useAuth()

  if (loading) {
    return (
      <div className="min-h-screen bg-dark-950 flex justify-center items-center">
        <Loader className="h-10 w-10 text-brand-500 animate-spin" />
      </div>
    )
  }

  if (!user) {
    return <Navigate to="/login" replace />
  }

  if (passwordChangeRequired) return <Navigate to="/first-login" replace />

  if (profile) {
    if (profile.approved_status === 'pending') {
      return <Navigate to="/pending-approval" replace />
    }
    if (profile.approved_status === 'rejected') {
      return <Navigate to="/rejected" replace />
    }
    if (profile.totp_secret && sessionStorage.getItem('totp_verified_' + user.id) !== 'true') {
      return <Navigate to="/verify-otp" replace />
    }
    if (profile.role !== 'admin' && profile.role !== 'supervisor') {
      return <Navigate to="/" replace />
    }
  }

  return children
}

export default AdminRoute
