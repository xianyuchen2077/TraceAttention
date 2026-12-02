"""Compare the first Windows executable icon group with the product ICO."""
import ctypes
from ctypes import wintypes
from pathlib import Path
import struct
import sys


def check(executable, icon_path):
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    ptr = ctypes.c_void_p
    callback = ctypes.WINFUNCTYPE(wintypes.BOOL, ptr, ptr, ptr, ctypes.c_ssize_t)

    def function(name, result, *arguments):
        fn = getattr(kernel, name)
        fn.restype, fn.argtypes = result, arguments
        return fn

    load = function("LoadLibraryExW", ptr, wintypes.LPCWSTR, ptr, wintypes.DWORD)
    enumerate_names = function("EnumResourceNamesW", wintypes.BOOL, ptr, ptr, callback, ctypes.c_ssize_t)
    find = function("FindResourceW", ptr, ptr, ptr, ptr)
    size = function("SizeofResource", wintypes.DWORD, ptr, ptr)
    load_resource = function("LoadResource", ptr, ptr, ptr)
    lock = function("LockResource", ptr, ptr)
    release = function("FreeLibrary", wintypes.BOOL, ptr)

    # Map resources without loading DLL dependencies or executing the program.
    module = load(str(executable.resolve()), None, 0x02)
    if not module:
        raise ctypes.WinError(ctypes.get_last_error())

    def resource(name, kind):
        handle = find(module, name, kind)
        if not handle:
            raise ctypes.WinError(ctypes.get_last_error())
        address = lock(load_resource(module, handle))
        if not address:
            raise RuntimeError("Could not map the executable icon resource")
        return ctypes.string_at(address, size(module, handle))

    groups = []

    @callback
    def collect(_module, _kind, name, _param):
        # EnumResourceNames only guarantees the name pointer during the callback.
        groups.append(name if name <= 0xffff else ctypes.c_wchar_p(ctypes.wstring_at(name)))
        return True

    try:
        if not enumerate_names(module, 14, collect, 0) or not groups:
            raise RuntimeError("No RT_GROUP_ICON in executable")
        name = groups[0]
        group = resource(name if isinstance(name, int) else ctypes.cast(name, ptr), 14)
        ico = icon_path.read_bytes()
        if ico[:6] != group[:6] or ico[:4] != b"\x00\x00\x01\x00":
            raise ValueError("Executable icon group differs from source ICO header")
        count = struct.unpack_from("<H", ico, 4)[0]
        if not count:
            raise ValueError("Empty icon group")
        for i in range(count):
            src = 6 + 16 * i
            dst = 6 + 14 * i
            length, offset = struct.unpack_from("<II", ico, src + 8)
            resource_id = struct.unpack_from("<H", group, dst + 12)[0]
            if (ico[src:src+2] != group[dst:dst+2] or length == 0 or
                    len(ico[offset:offset+length]) != length or
                    resource(resource_id, 3) != ico[offset:offset+length]):
                raise ValueError(f"Executable icon frame {i + 1} differs from source ICO")
        print(f"Verified all {count} embedded icon frames in {executable.name}")
    finally:
        release(module)


if __name__ == "__main__":
    check(Path(sys.argv[1]), Path(sys.argv[2]))
