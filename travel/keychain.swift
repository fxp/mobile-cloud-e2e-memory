// The root is generated on the user's Mac. Only the Vault reads stdout over a private pipe.
import Foundation
import Security

func stop(_ status: OSStatus) -> Never {
    FileHandle.standardError.write(Data("Keychain OSStatus \(status)\n".utf8))
    exit(1)
}
let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "mobile-cloud-e2e-memory.travel.v2",
    kSecAttrAccount as String: CommandLine.arguments[1]
]
func readRoot() -> Data? {
    var options = query
    options[kSecReturnData as String] = true
    var result: CFTypeRef?
    let status = SecItemCopyMatching(options as CFDictionary, &result)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let key = result as? Data, key.count == 32 else { stop(status) }
    return key
}
func root() -> Data {
    if let existing = readRoot() { return existing }
    guard CommandLine.arguments.last == "create" else { stop(errSecItemNotFound) }
    var bytes = [UInt8](repeating: 0, count: 32)
    let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
    guard status == errSecSuccess else { stop(status) }
    var item = query
    let key = Data(bytes)
    item[kSecValueData as String] = key
    item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    let saved = SecItemAdd(item as CFDictionary, nil)
    if saved == errSecDuplicateItem, let existing = readRoot() { return existing }
    guard saved == errSecSuccess else { stop(saved) }
    return key
}
FileHandle.standardOutput.write(root())
