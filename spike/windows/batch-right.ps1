Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;

public static class SpikeBatchRight
{
    [StructLayout(LayoutKind.Sequential)]
    private struct ObjectAttributes
    {
        public int Length;
        public IntPtr RootDirectory;
        public IntPtr ObjectName;
        public uint Attributes;
        public IntPtr SecurityDescriptor;
        public IntPtr SecurityQualityOfService;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct UnicodeString
    {
        public ushort Length;
        public ushort MaximumLength;
        [MarshalAs(UnmanagedType.LPWStr)]
        public string Buffer;
    }

    [DllImport("advapi32.dll")]
    private static extern uint LsaOpenPolicy(IntPtr systemName, ref ObjectAttributes attributes,
        uint access, out IntPtr policy);

    [DllImport("advapi32.dll")]
    private static extern uint LsaAddAccountRights(IntPtr policy, byte[] sid, ref UnicodeString right, uint count);

    [DllImport("advapi32.dll")]
    private static extern uint LsaRemoveAccountRights(IntPtr policy, byte[] sid, byte allRights,
        ref UnicodeString right, uint count);

    [DllImport("advapi32.dll")]
    private static extern uint LsaNtStatusToWinError(uint status);

    [DllImport("advapi32.dll")]
    private static extern uint LsaClose(IntPtr policy);

    private static void Check(uint status)
    {
        if (status != 0)
            throw new Win32Exception((int)LsaNtStatusToWinError(status));
    }

    public static void Set(string sidText, bool grant)
    {
        const uint PolicyLookupNames = 0x800;
        const uint PolicyCreateAccount = 0x10;
        const string rightName = "SeBatchLogonRight";
        var sid = new SecurityIdentifier(sidText);
        var binarySid = new byte[sid.BinaryLength];
        sid.GetBinaryForm(binarySid, 0);
        var attributes = new ObjectAttributes { Length = Marshal.SizeOf(typeof(ObjectAttributes)) };
        var right = new UnicodeString {
            Length = (ushort)(rightName.Length * 2),
            MaximumLength = (ushort)((rightName.Length + 1) * 2),
            Buffer = rightName,
        };

        IntPtr policy;
        Check(LsaOpenPolicy(IntPtr.Zero, ref attributes, PolicyLookupNames | PolicyCreateAccount, out policy));
        try {
            Check(grant
                ? LsaAddAccountRights(policy, binarySid, ref right, 1)
                : LsaRemoveAccountRights(policy, binarySid, 0, ref right, 1));
        } finally {
            Check(LsaClose(policy));
        }
    }
}
'@
