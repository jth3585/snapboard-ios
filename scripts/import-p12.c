// One-shot importer for the temporary macOS signing keychain.
// Input is a UTF-8 password, NUL, and the unmodified P12, via stdin only.
// No key material is written to files, stdout or stderr by this helper.
#include <stdio.h>
#include <string.h>
#include <openssl/pkcs12.h>
#include <openssl/crypto.h>
#ifdef __APPLE__
#include <Security/Security.h>
#include <CoreFoundation/CoreFoundation.h>
#endif

enum {
    INVALID_CONTAINER = 10, INTEGRITY_FAILED, DECODE_FAILED, WRONG_PAIR,
    KEYCHAIN_OPEN_FAILED = 20, ACCESS_FAILED, KEY_IMPORT_FAILED, CERT_IMPORT_FAILED
};

#ifdef __APPLE__
static int install(const char *path, EVP_PKEY *key, X509 *cert) {
    int result = KEYCHAIN_OPEN_FAILED;
    SecKeychainRef chain = NULL;
    SecTrustedApplicationRef codesign = NULL;
    SecAccessRef access = NULL;
    CFArrayRef apps = NULL, attributes = NULL;
    CFDataRef keyData = NULL, certData = NULL;
    SecCertificateRef leaf = NULL;
    unsigned char *keyDer = NULL, *certDer = NULL;
    int keySize = 0;

    if (SecKeychainOpen(path, &chain) != errSecSuccess) goto done;
    result = ACCESS_FAILED;
    if (SecTrustedApplicationCreateFromPath("/usr/bin/codesign", &codesign) != errSecSuccess) goto done;
    const void *trusted[] = {codesign};
    apps = CFArrayCreate(NULL, trusted, 1, &kCFTypeArrayCallBacks);
    if (!apps || SecAccessCreate(CFSTR("Distribution signing"), apps, &access) != errSecSuccess) goto done;
    const void *flags[] = {kSecAttrIsPermanent, kSecAttrIsSensitive};
    attributes = CFArrayCreate(NULL, flags, 2, &kCFTypeArrayCallBacks);
    if (!attributes) goto done;
    SecItemImportExportKeyParameters params = {
        .version = SEC_KEY_IMPORT_EXPORT_PARAMS_VERSION, .accessRef = access,
        .flags = kSecKeyImportOnlyOne, .keyAttributes = attributes
    };
    result = KEY_IMPORT_FAILED;
    keySize = i2d_PrivateKey(key, &keyDer);
    if (keySize <= 0) goto done;
    keyData = CFDataCreateWithBytesNoCopy(NULL, keyDer, keySize, kCFAllocatorNull);
    SecExternalFormat format = kSecFormatOpenSSL;
    SecExternalItemType type = kSecItemTypePrivateKey;
    if (!keyData || SecItemImport(keyData, NULL, &format, &type, 0, &params, chain, NULL) != errSecSuccess)
        goto done;

    result = CERT_IMPORT_FAILED;
    int certSize = i2d_X509(cert, &certDer);
    if (certSize <= 0) goto done;
    certData = CFDataCreate(NULL, certDer, certSize);
    if (!certData || !(leaf = SecCertificateCreateWithData(NULL, certData))) goto done;
    if (SecCertificateAddToKeychain(leaf, chain) != errSecSuccess) goto done;
    result = 0;
done:
    if (leaf) CFRelease(leaf);
    if (certData) CFRelease(certData);
    if (keyData) CFRelease(keyData);
    if (attributes) CFRelease(attributes);
    if (access) CFRelease(access);
    if (apps) CFRelease(apps);
    if (codesign) CFRelease(codesign);
    if (chain) CFRelease(chain);
    if (keyDer) OPENSSL_clear_free(keyDer, keySize > 0 ? (size_t)keySize : 0);
    OPENSSL_free(certDer);
    return result;
}
#endif

int main(int argc, char **argv) {
    unsigned char input[65536];
    int result = INVALID_CONTAINER;
    PKCS12 *p12 = NULL;
    EVP_PKEY *key = NULL;
    X509 *cert = NULL;
    size_t size = fread(input, 1, sizeof(input), stdin);
    unsigned char *sep = memchr(input, 0, size);
    if (argc != 2 || ferror(stdin) || size == sizeof(input) || !sep ||
        sep == input || sep + 1 == input + size) goto done;
    const unsigned char *data = sep + 1;
    p12 = d2i_PKCS12(NULL, &data, (long)(input + size - data));
    if (!p12 || data != input + size || !PKCS12_mac_present(p12)) goto done;
    result = INTEGRITY_FAILED;
    if (PKCS12_verify_mac(p12, (const char *)input, -1) != 1) goto done;
    result = DECODE_FAILED;
    if (PKCS12_parse(p12, (const char *)input, &key, &cert, NULL) != 1) goto done;
    result = WRONG_PAIR;
    if (!cert || !key || X509_check_private_key(cert, key) != 1) goto done;
    // Non-macOS builds can exercise validation, but can never report an import.
    result = KEYCHAIN_OPEN_FAILED;
#ifdef __APPLE__
    result = install(argv[1], key, cert);
#else
    (void)argv;
#endif
done:
    OPENSSL_cleanse(input, sizeof(input));
    EVP_PKEY_free(key);
    X509_free(cert);
    PKCS12_free(p12);
    return result;
}
