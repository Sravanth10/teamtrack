# Used only as a captured subprocess by supabase-management.mjs. Never run this
# file directly: stdout carries the existing CLI token to its parent process.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TeamTrackCliCredential {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct Credential {
    public UInt32 Flags, Type;
    public string TargetName, Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public UInt32 CredentialBlobSize;
    public IntPtr CredentialBlob;
    public UInt32 Persist, AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias, UserName;
  }
  [DllImport("advapi32.dll", EntryPoint="CredReadW", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool Read(string target, UInt32 type, UInt32 flags, out IntPtr credential);
  [DllImport("advapi32.dll", SetLastError=true)]
  public static extern void CredFree(IntPtr credential);
}
'@
$credentialPointer = [IntPtr]::Zero
if (-not [TeamTrackCliCredential]::Read('Supabase CLI:supabase', 1, 0, [ref]$credentialPointer)) {
  throw 'The signed-in Supabase CLI credential is unavailable.'
}
try {
  $credentialEntry = [Runtime.InteropServices.Marshal]::PtrToStructure($credentialPointer, [type][TeamTrackCliCredential+Credential])
  $credentialBytes = New-Object byte[] $credentialEntry.CredentialBlobSize
  [Runtime.InteropServices.Marshal]::Copy($credentialEntry.CredentialBlob, $credentialBytes, 0, $credentialBytes.Length)
  [Console]::Out.Write([Convert]::ToBase64String($credentialBytes))
} finally {
  [TeamTrackCliCredential]::CredFree($credentialPointer)
}
