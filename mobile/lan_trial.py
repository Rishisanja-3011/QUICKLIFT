import argparse
import ipaddress
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID


def prepare(address, folder):
    folder.mkdir(parents=True, exist_ok=True)
    ca_file = folder / 'ca.pem'
    cert_file = folder / 'server.pem'
    key_file = folder / 'server-key.pem'
    if all(path.is_file() for path in (ca_file, cert_file, key_file)):
        return

    now = datetime.now(timezone.utc)
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, 'QuickLift Wi-Fi Trial')])
    ca_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    server_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, str(address))])
    server_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    def certificate(name, public_key):
        return (x509.CertificateBuilder().subject_name(name).issuer_name(ca_name)
                .public_key(public_key).serial_number(x509.random_serial_number())
                .not_valid_before(now - timedelta(days=1)).not_valid_after(now + timedelta(days=90)))

    ca_cert = (certificate(ca_name, ca_key.public_key())
               .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
               .add_extension(x509.SubjectKeyIdentifier.from_public_key(ca_key.public_key()), critical=False)
               .add_extension(x509.KeyUsage(digital_signature=False, content_commitment=False, key_encipherment=False,
                                            data_encipherment=False, key_agreement=False, key_cert_sign=True,
                                            crl_sign=True, encipher_only=None, decipher_only=None), critical=True)
               .sign(ca_key, hashes.SHA256()))
    server_cert = (certificate(server_name, server_key.public_key())
                   .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
                   .add_extension(x509.SubjectAlternativeName([x509.IPAddress(address)]), critical=False)
                   .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False)
                   .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
                   .sign(ca_key, hashes.SHA256()))
    ca_file.write_bytes(ca_cert.public_bytes(serialization.Encoding.PEM))
    cert_file.write_bytes(server_cert.public_bytes(serialization.Encoding.PEM))
    key_file.write_bytes(server_key.private_bytes(serialization.Encoding.PEM,
                                                  serialization.PrivateFormat.PKCS8,
                                                  serialization.NoEncryption()))


def serve(address, folder, port):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from app import app, scheduler
    from werkzeug.serving import run_simple
    from werkzeug.wrappers import Response

    scheduler.pause()

    def mobile_only(environ, start_response):
        if environ.get('PATH_INFO', '').startswith('/api/mobile/v1/'):
            return app(environ, start_response)
        return Response('Not Found', status=404)(environ, start_response)

    run_simple(str(address), port, mobile_only,
               threaded=True, ssl_context=(str(folder / 'server.pem'), str(folder / 'server-key.pem')))


def main():
    parser = argparse.ArgumentParser(description='Prepare or serve the QuickLift Android Wi-Fi trial.')
    parser.add_argument('command', choices=('prepare', 'serve'))
    parser.add_argument('address', type=ipaddress.IPv4Address)
    parser.add_argument('--port', type=int, default=5443)
    args = parser.parse_args()
    if not any(args.address in ipaddress.ip_network(network) for network in ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16')):
        parser.error('Use the laptop’s private Wi-Fi IPv4 address.')
    folder = Path(__file__).resolve().parent / '.expo' / 'lan' / str(args.address)
    if args.command == 'prepare':
        prepare(args.address, folder)
        print(folder / 'ca.pem')
    else:
        serve(args.address, folder, args.port)


if __name__ == '__main__':
    main()
